"""Keeps this device registered and turns queued documents into commands."""

from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from typing import Any, Optional

from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

from . import __version__, settings, system
from .executor import KILL_GRACE_S, CommandExecutor
from .files import FileSyncer
from .retry import LONG_MAX_DELAY, LONG_MAX_RETRIES, NETWORK_EXCEPTIONS, with_retry

HEARTBEAT_RETRY_S = 10
# Each heartbeat comes back through the device listener. When it does not, the connection
# is dead even though gRPC may not have noticed.
ECHO_GRACE_S = 45
RENEW_LISTENER_S = 10 * 60
REMEMBERED_COMMANDS = 500


def startup_command(filename: str) -> Optional[str]:
    """How to run a file from shared/, or None if there is no obvious way."""
    path = settings.SHARED_DIR / filename
    quoted = subprocess.list2cmdline([str(path)]) if os.name == "nt" else shlex.quote(str(path))
    suffix = path.suffix.lower()
    if suffix == ".py":
        # Not every system has a "python". Fall back to the one running the agent.
        python = "python" if shutil.which("python") else shlex.quote(sys.executable)
        return f"{python} {quoted}"
    if suffix in (".sh", ".bash"):
        return f"bash {quoted}"
    if suffix == ".ps1":
        return f"powershell -ExecutionPolicy Bypass -File {quoted}"
    if suffix in (".bat", ".cmd") or os.access(path, os.X_OK):
        return quoted
    return None


class Device:
    def __init__(self, device_id: str, db: Any, syncer: Optional[FileSyncer] = None):
        self.id = device_id
        self.db = db
        self.ref = db.collection("devices").document(device_id)
        self.config = settings.DeviceConfig()
        self.syncer = syncer or FileSyncer(device_id)
        self.active: dict[str, CommandExecutor] = {}
        self._seen: OrderedDict[str, None] = OrderedDict()
        self._unsaved: list[tuple[Any, dict[str, Any]]] = []
        self._lock = threading.Lock()
        self._stopping = threading.Event()
        self._queue_ready = False
        self._startup_done = False
        self._commands_watch: Any = None
        self._device_watch: Any = None
        self._last_event = time.monotonic()
        self._renewed = 0.0
        self._files_changed: Any = None

    # Lifecycle

    def run(self) -> None:
        self.register()
        self._watch_config()
        self.syncer.start()
        threading.Thread(target=self._heartbeats, name="heartbeat", daemon=True).start()
        while not self._stopping.is_set():
            self.step()
            self._stopping.wait(self.config.polling_rate)

    def step(self) -> None:
        self._forget_finished()
        self._save_unsaved()
        # Commands and the startup file wait until the old queue is closed. That
        # needs the network, which may be missing for a while after a power cut.
        self._queue_ready = self._queue_ready or self.close_old_commands()
        if self._queue_ready:
            self._check_listener()
            if not self._startup_done:
                # Let changed scripts arrive first.
                self.syncer.first_pass.wait(timeout=30)
                self.run_startup_file()

    def shutdown(self) -> None:
        """Stop every command, then exit so the launcher can start a fresh agent.

        Leaving commands behind would start a second copy of the startup file
        while the first still holds its camera, port or lock.
        """
        with self._lock:
            if self._stopping.is_set():
                return
            self._stopping.set()
            running = [executor for executor in self.active.values() if executor.is_alive()]
        print(f"Stopping agent and {len(running)} command(s)...")
        self.syncer.stop()
        for executor in running:
            executor.interrupt()
        deadline = time.monotonic() + KILL_GRACE_S + 3
        for executor in running:
            if executor is not threading.current_thread():
                executor.join(timeout=max(0, deadline - time.monotonic()))
        sys.stdout.flush()
        # Network threads can block for minutes, so do not wait for them.
        os._exit(0)

    # Device document

    def _read_device(self, operation: str) -> Any:
        return with_retry(
            self.ref.get,
            max_retries=3,
            retry_delay=2.0,
            max_delay=10.0,
            operation_name=operation,
            suppress_final_error=True,
            should_stop=self._stopping.is_set,
        )

    def register(self) -> None:
        snapshot = self._read_device("load settings")
        if snapshot is None:
            print("Could not reach Firestore. Using default settings until it answers.")
        elif snapshot.exists:
            self.config.update(snapshot.to_dict())

        emails = settings.allowed_emails()
        if not emails:
            print("Warning: ALLOWED_EMAILS is empty, so nobody can see this device in the console.")
        data = {
            **system.status(),
            "last_seen": firestore.SERVER_TIMESTAMP,
            "status": "online",
            "agent_version": __version__,
            "allowed_emails": emails,
        }
        if snapshot is not None:
            # Otherwise the defaults would replace settings we could not read.
            data.update(self.config.as_dict())
        saved = with_retry(
            lambda: self.ref.set(data, merge=True),
            max_retries=LONG_MAX_RETRIES,
            retry_delay=2,
            max_delay=LONG_MAX_DELAY,
            operation_name="register device",
            suppress_final_error=True,
            should_stop=self._stopping.is_set,
        )
        if saved is None:
            self._save_later(self.ref, data)
        else:
            print(f"Device {self.id} registered.")

    def _watch_config(self) -> None:
        try:
            self._device_watch = self.ref.on_snapshot(self._on_device)
        except Exception as e:
            print(f"Settings will not update live: {type(e).__name__}: {e}")

    def _on_device(self, docs: Any, _changes: Any, _read_time: Any) -> None:
        self._last_event = time.monotonic()
        for doc in docs:
            data = doc.to_dict() or {}
            files_changed = data.get("files_changed_at")
            if files_changed != self._files_changed:
                self._files_changed = files_changed
                self.syncer.sync_soon()
            changed = self.config.update(data)
            if changed:
                print("Settings changed: " + ", ".join(f"{k}={v}" for k, v in changed.items()))

    def _heartbeats(self) -> None:
        """Runs on its own thread so a slow network never delays commands."""
        failures = 0
        while not self._stopping.is_set():
            if self.send_heartbeat():
                if failures:
                    print("Heartbeat: network restored.")
                failures = 0
                self._stopping.wait(self.config.heartbeat_interval)
            else:
                failures += 1
                if failures == 1 or failures % 5 == 0:
                    print(f"Heartbeat: network unavailable (failure #{failures}).")
                self._stopping.wait(HEARTBEAT_RETRY_S)

    def send_heartbeat(self) -> bool:
        data = {"last_seen": firestore.SERVER_TIMESTAMP, "stats": system.stats(), "mode": "active"}
        git = system.git_info()
        if git:
            data["git"] = git
        return (
            with_retry(
                lambda: self.ref.update(data),
                max_retries=3,
                max_delay=5.0,
                operation_name="send heartbeat",
                suppress_final_error=True,
                should_stop=self._stopping.is_set,
            )
            is not None
        )

    # Commands

    def _with_status(self, status: str) -> Any:
        return self.ref.collection("commands").where(filter=FieldFilter("status", "==", status))

    def close_old_commands(self) -> bool:
        """Close commands the previous agent left open. False means try again later.

        Pending ones are cancelled, not run. They may be hours old by now.
        """

        def close() -> int:
            batch = self.db.batch()
            count = 0
            for old, new, message in (
                ("processing", "completed", "Command interrupted by agent restart."),
                ("pending", "cancelled", "Command cancelled by agent restart."),
            ):
                for doc in self._with_status(old).limit(200).get():
                    data = {"status": new, "completed_at": firestore.SERVER_TIMESTAMP, "error": "Agent restarted"}
                    if not (doc.to_dict() or {}).get("output"):
                        data["output"] = message
                    batch.update(doc.reference, data)
                    count += 1
            if count:
                batch.commit()
                print(f"Closed {count} command(s) from the previous run.")
            return count

        try:
            while with_retry(
                close,
                max_retries=5,
                retry_delay=2.0,
                max_delay=15.0,
                operation_name="close old commands",
                should_stop=self._stopping.is_set,
            ):
                pass
        except NETWORK_EXCEPTIONS:
            return False
        except Exception:
            pass  # Already logged. Trying again would not help, and new commands should still run.
        return not self._stopping.is_set()

    def _watch_commands(self) -> None:
        self._renewed = time.monotonic()
        try:
            self._commands_watch = self._with_status("pending").on_snapshot(self._on_commands)
        except Exception as e:
            # Polling still picks up commands, and the next check tries again.
            print(f"Could not listen for commands (will retry): {type(e).__name__}: {e}")
            self._commands_watch = None

    def _on_commands(self, _docs: Any, changes: Any, _read_time: Any) -> None:
        self._last_event = time.monotonic()
        for change in changes:
            if change.type.name == "ADDED":
                self.start_command(change.document.id, change.document.to_dict())

    def _check_listener(self) -> None:
        """Replace listeners that have gone quiet, and look for commands they missed."""
        now = time.monotonic()
        quiet = now - self._last_event > self.config.heartbeat_interval + ECHO_GRACE_S
        watch = self._commands_watch
        if watch is not None and watch.is_active and not quiet and now - self._renewed < RENEW_LISTENER_S:
            return
        if quiet or not getattr(self._device_watch, "is_active", False):
            self._close(self._device_watch)
            self._watch_config()
        self._close(watch)
        self._watch_commands()

        docs = with_retry(
            lambda: list(self._with_status("pending").get()),
            max_retries=3,
            max_delay=5.0,
            operation_name="poll commands",
            suppress_final_error=True,
            should_stop=self._stopping.is_set,
        )
        for doc in docs or []:
            self.start_command(doc.id, doc.to_dict())

    @staticmethod
    def _close(watch: Any) -> None:
        if watch is not None:
            try:
                watch.unsubscribe()
            except Exception as e:
                print(f"Could not close the old listener: {type(e).__name__}: {e}")

    def start_command(self, cmd_id: str, data: dict[str, Any]) -> bool:
        """Start a command once, however many times the queue reports it.

        A document stays "pending" if the write that claims it was lost, so the
        document alone cannot say whether a command already ran.
        """
        with self._lock:
            if self._stopping.is_set() or cmd_id in self._seen:
                return False
            self._seen[cmd_id] = None
            while len(self._seen) > REMEMBERED_COMMANDS:
                self._seen.popitem(last=False)
            executor = CommandExecutor(cmd_id, data, self.ref, self.config, self.shutdown, self._save_later)
            self.active[cmd_id] = executor
            executor.start()
        return True

    def _forget_finished(self) -> None:
        with self._lock:
            for cmd_id in [i for i, e in self.active.items() if not e.is_alive()]:
                del self.active[cmd_id]

    def _save_later(self, ref: Any, data: dict[str, Any]) -> None:
        with self._lock:
            self._unsaved.append((ref, data))

    def _save_unsaved(self) -> None:
        """Send results that could not be written while the network was down."""
        with self._lock:
            waiting, self._unsaved = self._unsaved, []
        for ref, data in waiting:
            try:
                ref.set(data, merge=True) if ref is self.ref else ref.update(data)
            except Exception as e:
                if type(e).__name__ in ("NotFound", "InvalidArgument", "PermissionDenied"):
                    print(f"Dropping a result Firestore refused: {type(e).__name__}: {e}")
                else:
                    self._save_later(ref, data)

    # Startup file

    def run_startup_file(self) -> None:
        """Run the configured startup file once. Tries again later if offline."""
        snapshot = self._read_device("read startup file")
        if snapshot is None:
            return
        self._startup_done = True
        filename = (snapshot.to_dict() or {}).get("startup_file") if snapshot.exists else None
        if not filename:
            return
        if not (settings.SHARED_DIR / filename).is_file():
            print(f"Startup file {filename} is not in shared/. Skipping.")
            return
        command = startup_command(filename)
        if command is None:
            print(f"Do not know how to run {filename}. Skipping.")
            return

        cmd_id = f"startup_{int(time.time())}"
        data = {
            "command": command,
            "type": "shell",
            "status": "pending",
            "created_at": firestore.SERVER_TIMESTAMP,
            "is_startup": True,
        }
        with_retry(
            lambda: self.ref.collection("commands").document(cmd_id).set(data),
            max_retries=5,
            retry_delay=2.0,
            max_delay=15.0,
            operation_name="record startup command",
            suppress_final_error=True,
            should_stop=self._stopping.is_set,
        )
        print(f"Running startup file: {command}")
        self.start_command(cmd_id, data)
