"""Runs one command from the queue and reports back to its document."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import threading
import time
from collections import deque
from typing import Any, Callable, Optional

import requests
from firebase_admin import firestore

from . import settings, system
from .retry import LONG_MAX_DELAY, LONG_MAX_RETRIES, with_retry

MAX_LINES = 10_000
# Firestore rejects documents over 1 MiB, and one document holds both streams.
MAX_STREAM_BYTES = 450_000
KILL_GRACE_S = 5.0
KEEP_FINISHED_S = 300.0

# Commands whose output is still in memory, for the local API.
registry: dict[str, CommandExecutor] = {}


def truncate(text: str, max_chars: int) -> str:
    """Keep the end of the text, which is the recent part."""
    short = text[-max_chars:]
    raw = short.encode("utf-8", "replace")
    if len(raw) > MAX_STREAM_BYTES:
        short = raw[-MAX_STREAM_BYTES:].decode("utf-8", "ignore")
    return text if len(short) == len(text) else "... (truncated)\n" + short


class OutputBuffer:
    """Recent lines from one stream, safe to read while a command is writing."""

    def __init__(self) -> None:
        self._lines: deque[tuple[float, str]] = deque(maxlen=MAX_LINES)
        self._lock = threading.Lock()
        self.total = 0

    def append(self, line: str) -> None:
        with self._lock:
            self._lines.append((time.time(), line))
            self.total += 1

    def text(self, seconds: Optional[float] = None) -> str:
        cutoff = time.time() - seconds if seconds is not None else 0
        with self._lock:
            return "".join(line for at, line in self._lines if at >= cutoff)

    def read_from(self, stream: Any) -> None:
        try:
            for line in stream:
                self.append(line)
        except (OSError, ValueError):
            pass  # The pipe closed underneath us.
        finally:
            stream.close()


class ProcessTree:
    """A shell command and everything it starts.

    Signalling only the shell leaves the real program running without a parent.
    Each command therefore gets its own process group and is stopped as a group.
    """

    def __init__(self, command: str):
        env = {**os.environ, "PYTHONUNBUFFERED": "1"}
        self.process = subprocess.Popen(
            command,
            shell=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            env=env,
            cwd=settings.AGENT_DIR,
            start_new_session=os.name != "nt",
        )

    def _signal(self, sig: int) -> bool:
        """Signal the group. False means nothing is left that we can signal."""
        try:
            os.killpg(self.process.pid, sig)
            return True
        except (ProcessLookupError, PermissionError):
            return False

    def stop(self, grace: float = KILL_GRACE_S) -> None:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.process.pid)], capture_output=True, check=False)
        elif self._signal(signal.SIGTERM):
            deadline = time.monotonic() + grace
            while time.monotonic() < deadline:
                self.process.poll()  # Reap the shell so only live members keep the group.
                if not self._signal(0):
                    break
                time.sleep(0.05)
            else:
                self._signal(signal.SIGKILL)
        try:
            self.process.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            self.process.kill()


class CommandExecutor(threading.Thread):
    def __init__(
        self,
        cmd_id: str,
        cmd_data: dict[str, Any],
        device_ref: Any,
        config: settings.DeviceConfig,
        restart: Callable[[], None],
        save_later: Callable[[Any, dict[str, Any]], None],
    ):
        super().__init__(name=f"command-{cmd_id}", daemon=True)
        self.cmd_id = cmd_id
        self.cmd_data = cmd_data
        self.cmd_ref = device_ref.collection("commands").document(cmd_id)
        self.config = config
        self.stdout = OutputBuffer()
        self.stderr = OutputBuffer()
        self.tree: Optional[ProcessTree] = None
        self._restart = restart
        self._save_later = save_later
        self._cancel = threading.Event()
        self._shutdown = threading.Event()
        self._finished = threading.Event()
        self._last_request_id: Optional[str] = None
        self._next_heartbeat = 0.0

    # Used by the agent and the local API

    @property
    def running(self) -> bool:
        return self.tree is not None and self.tree.process.poll() is None

    def interrupt(self) -> None:
        """Stop because the agent is exiting. The next agent closes the document."""
        self._shutdown.set()
        self._cancel.set()

    # Running

    def run(self) -> None:
        kind = self.cmd_data.get("type", "shell")
        self._log(f"Executing {kind}: {self.cmd_data.get('command')}")
        registry[self.cmd_id] = self
        listener = self._listen()
        try:
            self._update({"status": "processing", "started_at": firestore.SERVER_TIMESTAMP}, "mark processing")
            if kind == "restart":
                self._run_restart()
            elif kind == "reboot":
                self._run_reboot()
            elif kind == "api":
                self._run_api()
            else:
                self._run_shell()
        except Exception as e:
            self._log(f"Error: {e}")
            self._finish({"error": str(e)})
        finally:
            if listener:
                try:
                    listener.unsubscribe()
                except Exception as e:
                    self._log(f"Could not unsubscribe: {type(e).__name__}: {e}")
            forget = threading.Timer(KEEP_FINISHED_S, registry.pop, (self.cmd_id, None))
            forget.daemon = True
            forget.start()

    def _run_restart(self) -> None:
        self._finish({"output": "Agent restarting..."}, retries=5)
        self._restart()

    def _run_reboot(self) -> None:
        self._finish({"output": "Device rebooting..."}, retries=5)
        try:
            system.reboot()
        except (OSError, subprocess.SubprocessError) as e:
            detail = getattr(e, "stderr", None) or e
            self._finish({"output": "", "error": f"Could not reboot: {detail}"})

    def _run_api(self) -> None:
        method = self.cmd_data.get("method", "GET")
        url = "http://127.0.0.1:{}{}".format(settings.api_address()[1], self.cmd_data.get("endpoint", "/health"))
        response = requests.request(method, url, json=self.cmd_data.get("body") or {}, timeout=30)
        try:
            output = json.dumps(response.json(), indent=2)
        except ValueError:
            output = response.text
        self._finish({"output": truncate(output, self.config.max_output_chars), "return_code": response.status_code})

    def _run_shell(self) -> None:
        command = self.cmd_data.get("command")
        if not command:
            raise ValueError("No command string provided")

        self.tree = ProcessTree(command)
        process = self.tree.process
        readers = [
            threading.Thread(target=buffer.read_from, args=(stream,), daemon=True)
            for buffer, stream in ((self.stdout, process.stdout), (self.stderr, process.stderr))
        ]
        for reader in readers:
            reader.start()

        self._next_heartbeat = time.monotonic() + self.config.heartbeat_interval
        while not self._cancel.is_set():
            try:
                process.wait(timeout=0.5)
                break
            except subprocess.TimeoutExpired:
                self._heartbeat()
        else:
            self._log("Stopping")
            self.tree.stop()

        # A background process may still hold the pipes open, so do not wait for long.
        for reader in readers:
            reader.join(timeout=1)

        if self._shutdown.is_set():
            return
        self._finish(
            {**self._output(), "return_code": process.returncode},
            status="cancelled" if self._cancel.is_set() else "completed",
        )

    # Reporting

    def _output(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "last_activity": firestore.SERVER_TIMESTAMP,
            "output_lines": self.stdout.total,
            "error_lines": self.stderr.total,
        }
        for field, buffer in (("output", self.stdout), ("error", self.stderr)):
            text = truncate(buffer.text(), self.config.max_output_chars)
            if text:
                data[field] = text
        return data

    def _finish(self, data: dict[str, Any], status: str = "completed", retries: int = LONG_MAX_RETRIES) -> None:
        """Record the result. If the network stays down, the agent keeps trying."""
        # From here a late output request must not replace the full output.
        self._finished.set()
        data = {
            **data,
            "status": status,
            "completed_at": firestore.SERVER_TIMESTAMP,
            "output_request": firestore.DELETE_FIELD,
        }
        if not self._update(data, "record result", max_retries=retries, max_delay=LONG_MAX_DELAY):
            self._save_later(self.cmd_ref, data)

    def _heartbeat(self) -> None:
        """Show that a long command is alive. Output stays in memory until asked for."""
        if time.monotonic() < self._next_heartbeat:
            return
        sent = self._update(
            {
                "last_activity": firestore.SERVER_TIMESTAMP,
                "output_lines": self.stdout.total,
                "error_lines": self.stderr.total,
            },
            "command heartbeat",
            max_retries=2,
            retry_delay=0.5,
            max_delay=2.0,
        )
        self._next_heartbeat = time.monotonic() + (self.config.heartbeat_interval if sent else 10)

    def _update(self, data: dict[str, Any], operation: str, **retry: Any) -> bool:
        result = with_retry(
            lambda: self.cmd_ref.update(data),
            operation_name=operation,
            log_prefix=f"[{self.cmd_id}]",
            suppress_final_error=True,
            should_stop=self._shutdown.is_set,
            **retry,
        )
        return result is not None

    def _listen(self) -> Any:
        """Watch for kill and output requests. The command runs even if this fails."""
        try:
            return self.cmd_ref.on_snapshot(self.on_doc_update)
        except Exception as e:
            self._log(f"No live updates for this command: {type(e).__name__}: {e}")
            return None

    def on_doc_update(self, docs: Any, _changes: Any, _read_time: Any) -> None:
        try:
            for doc in docs if hasattr(docs, "__iter__") else [docs]:
                data = doc.to_dict() or {}
                if data.get("kill_signal") is True:
                    self._cancel.set()
                request = data.get("output_request")
                if isinstance(request, dict):
                    self._answer_output_request(request)
        except Exception as e:
            self._log(f"Error handling update: {type(e).__name__}: {e}")

    def _answer_output_request(self, request: dict[str, Any]) -> None:
        request_id = request.get("request_id")
        if self._finished.is_set() or not request_id or request_id == self._last_request_id:
            return
        self._last_request_id = request_id
        seconds = request.get("seconds", 60)
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)):
            seconds = 60
        limit = self.config.max_output_chars
        self._update(
            {
                "output": truncate(self.stdout.text(seconds), limit),
                "error": truncate(self.stderr.text(seconds), limit),
                "output_lines": self.stdout.total,
                "error_lines": self.stderr.total,
                "output_request": firestore.DELETE_FIELD,
            },
            "send output",
            max_retries=2,
            retry_delay=0.5,
        )

    def _log(self, message: str) -> None:
        print(f"[{self.cmd_id}] {message}")
