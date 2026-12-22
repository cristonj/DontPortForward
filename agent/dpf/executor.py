"""Runs one command from the queue and reports back to its document."""

from __future__ import annotations

import json
import locale
import math
import os
import re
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

# Kept in memory for each stream. More than one document can hold.
MAX_BUFFER_BYTES = 1_000_000
READ_BYTES = 65_536
BLOCK_S = 0.25
# Firestore rejects documents over 1 MiB, and one document holds both streams.
MAX_STREAM_BYTES = 450_000
KILL_GRACE_S = 5.0
KEEP_FINISHED_S = 300.0
# Most commands end sooner than this. They skip the "processing" write and its listener.
CLAIM_AFTER_S = 0.25
OUTPUT_ENCODING = locale.getpreferredencoding(False) if os.name == "nt" else "utf-8"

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
    """The recent output of one stream, bounded however much a command prints.

    Output is kept as the raw blocks the command wrote. Splitting it into lines here
    would cost far more, and a command that never ends a line would fill the memory.
    """

    def __init__(self) -> None:
        self._blocks: deque[tuple[float, bytearray]] = deque()
        self._size = 0
        self._newlines = 0
        self._last = b"\n"
        self._lock = threading.Lock()

    @property
    def total(self) -> int:
        """Lines written so far, including an unfinished one."""
        return self._newlines + (self._last != b"\n")

    def append(self, data: bytes) -> None:
        now = time.monotonic()
        with self._lock:
            # Many small writes share a block, which keeps the count of blocks low.
            if self._blocks and now - self._blocks[-1][0] < BLOCK_S and len(self._blocks[-1][1]) < READ_BYTES:
                self._blocks[-1][1].extend(data)
            else:
                self._blocks.append((now, bytearray(data)))
            self._size += len(data)
            self._newlines += data.count(b"\n")
            self._last = data[-1:]
            while self._size > MAX_BUFFER_BYTES and len(self._blocks) > 1:
                self._size -= len(self._blocks.popleft()[1])

    def text(self, seconds: Optional[float] = None) -> str:
        with self._lock:
            blocks = list(self._blocks)
            start = 0
            if seconds is not None:
                cutoff = time.monotonic() - seconds
                start = next((i for i, (at, _) in enumerate(blocks) if at >= cutoff), len(blocks))
            data = b"".join(block for _, block in blocks[start:])
            starts_inside_line = start > 0 and blocks[start - 1][1][-1:] != b"\n"
        if starts_inside_line:
            data = data.partition(b"\n")[2] or data
        text = data.decode(OUTPUT_ENCODING, "replace").replace("\r\n", "\n")
        # A progress bar rewrites its line with "\r". Keep what a terminal would show last.
        return re.sub(r"[^\n]*\r(?=[^\n])", "", text) if "\r" in text else text

    def read_from(self, stream: Any) -> None:
        try:
            while data := stream.read(READ_BYTES):
                self.append(data)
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
            bufsize=0,  # Hand over whatever is there instead of waiting for a full block.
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

    def _gone_within(self, seconds: float) -> bool:
        deadline = time.monotonic() + seconds
        while True:
            self.process.poll()  # Collect the shell so only live members keep the group.
            if not self._signal(0):
                return True
            if time.monotonic() > deadline:
                return False
            time.sleep(0.05)

    def stop(self, grace: float = KILL_GRACE_S) -> None:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(self.process.pid)], capture_output=True, check=False)
        elif self._signal(signal.SIGTERM) and not self._gone_within(grace):
            self._signal(signal.SIGKILL)
            # The next command may need the port or device that this one still holds.
            self._gone_within(2)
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
        self._wake = threading.Event()
        self._listener: Any = None
        self._last_request_id: Optional[str] = None
        self._last_sent: Optional[tuple[str, str]] = None
        self._next_heartbeat = 0.0

    # Used by the agent and the local API

    @property
    def running(self) -> bool:
        return self.tree is not None and self.tree.process.poll() is None

    def cancel(self) -> None:
        self._cancel.set()
        self._wake.set()

    def interrupt(self) -> None:
        """Stop because the agent is exiting. The next agent closes the document."""
        self._shutdown.set()
        self.cancel()

    # Running

    def run(self) -> None:
        kind = self.cmd_data.get("type", "shell")
        self._log(f"Executing {kind}: {self.cmd_data.get('command')}")
        registry[self.cmd_id] = self
        try:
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
            if self._listener:
                try:
                    self._listener.unsubscribe()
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
        # Most agents never need the API, so it starts with the first request.
        from . import api

        url = api.ensure_running() + self.cmd_data.get("endpoint", "/health")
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

        def wait() -> None:
            process.wait()
            self._wake.set()

        # Sleeping until something happens keeps a long command from using any CPU here.
        threading.Thread(target=wait, daemon=True).start()
        if not self._wake.wait(CLAIM_AFTER_S):
            self._listener = self._listen()
            self._update({"status": "processing", "started_at": firestore.SERVER_TIMESTAMP}, "mark processing")
            self._next_heartbeat = time.monotonic() + self.config.heartbeat_interval
            while not self._wake.wait(max(0.0, self._next_heartbeat - time.monotonic())):
                self._heartbeat()
        if self._cancel.is_set() and process.poll() is None:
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
                    self.cancel()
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
        seconds = _number(request.get("seconds"), 60)
        # A console that shows a few lines asks for a few, which matters on a mobile connection.
        limit = int(min(max(_number(request.get("max_chars"), math.inf), 1), self.config.max_output_chars))
        data: dict[str, Any] = {
            "output_lines": self.stdout.total,
            "error_lines": self.stderr.total,
            "output_request": firestore.DELETE_FIELD,
        }
        texts = (truncate(self.stdout.text(seconds), limit), truncate(self.stderr.text(seconds), limit))
        if texts != self._last_sent:
            data["output"], data["error"] = texts
        if self._update(data, "send output", max_retries=2, retry_delay=0.5):
            self._last_sent = texts

    def _log(self, message: str) -> None:
        print(f"[{self.cmd_id}] {message}")


def _number(value: Any, default: float) -> float:
    valid = isinstance(value, (int, float)) and not isinstance(value, bool) and value == value
    return value if valid else default
