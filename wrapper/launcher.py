"""Keeps the agent running and up to date.

This is the only part that cannot be repaired remotely, so it uses nothing but
the standard library and git, and undoes an update whose agent will not start.
"""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Optional

ROOT = Path(__file__).resolve().parent.parent
UPDATE_INTERVAL_S = 60
# An agent that dies sooner than this did not really start.
HEALTHY_AFTER_S = 60
MAX_BACKOFF_S = 300
FAILURES_BEFORE_ROLLBACK = 3
# The agent needs a few seconds to stop the commands it started.
STOP_TIMEOUT_S = 15
# Longer than any git command here can take.
STALE_LOCK_S = 3600


def log(message: str) -> None:
    print(message, flush=True)


def setting(name: str, root: Path = ROOT) -> str:
    """Read a setting from the environment, else web/.env.local or web/.env."""
    if name in os.environ:
        return os.environ[name]
    for file in (".env.local", ".env"):
        try:
            text = (root / "web" / file).read_text(encoding="utf-8")
        except OSError:
            continue
        found = re.findall(rf"^\s*(?:export\s+)?{name}\s*=\s*(.*?)\s*$", text, re.MULTILINE)
        return found[-1].strip("'\"") if found else ""
    return ""


def reboot_interval(root: Path = ROOT) -> float:
    """Seconds of uptime before a scheduled reboot, or 0 for never."""
    value = setting("DPF_REBOOT_HOURS", root)
    try:
        hours = float(value or 0)
    except ValueError:
        log(f"Ignoring DPF_REBOOT_HOURS={value!r}: not a number.")
        return 0
    # Below an hour a device could reboot faster than anyone can fix the setting.
    return max(hours, 1) * 3600 if hours > 0 else 0


def uptime() -> float:
    """Seconds since boot, or 0 if unknown."""
    try:
        if sys.platform == "win32":
            import ctypes

            ticks = ctypes.windll.kernel32.GetTickCount64
            ticks.restype = ctypes.c_uint64
            return ticks() / 1000
        if sys.platform == "darwin":
            out = subprocess.run(["sysctl", "-n", "kern.boottime"], capture_output=True, text=True, timeout=10).stdout
            return time.time() - int(re.search(r"sec = (\d+)", out).group(1))
        return float(Path("/proc/uptime").read_text().split()[0])
    except Exception as e:
        log(f"Could not read uptime: {e}")
        return 0


class Updater:
    """Follows the branch this clone has checked out, by fast-forward only."""

    def __init__(self, root: Path = ROOT):
        self.root = root
        self._last_message = ""
        self.enabled = (root / ".git").exists()
        if self.enabled:
            self.state_file = root / self.git("rev-parse", "--git-path", "dpf-update.json")
        else:
            log("Not a git clone. Automatic updates are off.")

    def git(self, *args: str, timeout: float = 30) -> str:
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        try:
            return subprocess.run(
                ["git", *args], cwd=self.root, env=env, capture_output=True, text=True, timeout=timeout, check=True
            ).stdout.strip()
        except subprocess.CalledProcessError as e:
            raise RuntimeError(f"git {args[0]} failed: {e.stderr.strip()}") from None

    def _state(self) -> dict[str, Any]:
        try:
            state = json.loads(self.state_file.read_text(encoding="utf-8"))
            return state if isinstance(state, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self, **state: Any) -> None:
        partial = self.state_file.with_suffix(".part")
        partial.write_text(json.dumps(state), encoding="utf-8")
        os.replace(partial, self.state_file)

    def _log_once(self, message: str) -> None:
        if message != self._last_message:
            log(message)
        self._last_message = message

    def update(self) -> bool:
        """Pull new commits. True means the code changed."""
        if not self.enabled:
            return False
        try:
            self.git("fetch", "--quiet", timeout=300)
            head, upstream = self.git("rev-parse", "HEAD"), self.git("rev-parse", "@{upstream}")
            if head == upstream:
                self._last_message = ""
                return False
            if self._state().get("rejected") == upstream:
                self._log_once(f"Skipping {upstream[:7]}: its agent did not start here. Waiting for a newer commit.")
                return False
            if self.git("merge-base", head, upstream) != head:
                self._log_once("This clone has its own commits. Not updating.")
                return False
            log(f"Updating {head[:7]} to {upstream[:7]}")
            self.git("merge", "--ff-only", "--quiet", upstream)
        except (RuntimeError, OSError, subprocess.SubprocessError) as e:
            self._log_once(f"Could not update: {e}")
            if ".lock" in str(e):
                self.clear_stale_locks()
            return False

        # Keep the last commit that worked if another update is still on trial.
        trial = self._state()
        self._save(previous=trial["previous"] if "trying" in trial else head, trying=upstream)
        try:
            self.check_code()
        except (RuntimeError, OSError, subprocess.SubprocessError) as e:
            log(str(e))
            return not self.rollback()
        return True

    def clear_stale_locks(self) -> None:
        """Losing power during a git command leaves a lock that blocks every later update."""
        folder = self.state_file.parent
        for lock in [*folder.glob("*.lock"), *folder.glob("refs/**/*.lock")]:
            try:
                if time.time() - lock.stat().st_mtime > STALE_LOCK_S:
                    lock.unlink()
                    log(f"Removed {lock.name}, left behind by an interrupted git command.")
            except OSError as e:
                log(f"Could not remove {lock.name}: {e}")

    def check_code(self) -> None:
        """Catch code this Python cannot even parse before switching to it."""
        result = subprocess.run(
            [sys.executable, "-m", "compileall", "-q", "agent/main.py", "agent/dpf", "wrapper"],
            cwd=self.root,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode:
            raise RuntimeError(f"New code does not compile: {(result.stdout + result.stderr).strip()[-500:]}")

    @property
    def on_trial(self) -> bool:
        return self.enabled and "trying" in self._state()

    def accept(self) -> None:
        if self.on_trial:
            log("Update is healthy.")
            self._save()

    def rollback(self) -> bool:
        """Return to the commit before the update and remember to skip this one."""
        state = self._state()
        try:
            # --keep refuses to overwrite local edits.
            self.git("reset", "--keep", state["previous"])
        except (KeyError, RuntimeError, OSError, subprocess.SubprocessError) as e:
            log(f"Could not roll back: {e}")
            return False
        self._save(rejected=state["trying"])
        log(f"Rolled back to {state['previous'][:7]}.")
        return True


class Launcher:
    def __init__(self, root: Path = ROOT):
        self.root = root
        self.updater = Updater(root)
        self.reboot_after = reboot_interval(root)
        self.stopping = threading.Event()
        self.agent: Optional[subprocess.Popen] = None
        self.started = 0.0
        self.failures = 0
        self.start_at = 0.0
        self.next_update = time.monotonic() + UPDATE_INTERVAL_S

    def start_agent(self) -> None:
        log("Starting agent")
        self.agent = subprocess.Popen([sys.executable, "main.py"], cwd=self.root / "agent")
        self.started = time.monotonic()

    def stop_agent(self) -> None:
        if self.agent is None or self.agent.poll() is not None:
            return
        self.agent.terminate()
        try:
            self.agent.wait(timeout=STOP_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            self.agent.kill()
            self.agent.wait()

    def restart_self(self) -> None:
        """Replace this process, so an update to the launcher takes effect too."""
        self.stop_agent()
        log("Restarting launcher")
        sys.stdout.flush()
        args = [sys.executable, *sys.argv]
        if sys.platform == "win32":
            args = [subprocess.list2cmdline([a]) for a in args]
        os.execv(sys.executable, args)

    def watch_agent(self) -> None:
        now = time.monotonic()
        if self.agent is None:
            if now >= self.start_at:
                self.start_agent()
            return

        code = self.agent.poll()
        if code is None:
            if now - self.started >= HEALTHY_AFTER_S and (self.failures or self.updater.on_trial):
                self.failures = 0
                self.updater.accept()
            return

        self.agent = None
        # Exit code 0 is a restart someone asked for.
        lived = now - self.started
        if (code == 0 and lived >= 5) or lived >= HEALTHY_AFTER_S:
            self.failures = 0
            self.start_at = now + 1
            log(f"Agent exited with code {code}.")
            return
        self.failures += 1
        if self.failures >= FAILURES_BEFORE_ROLLBACK and self.updater.on_trial:
            log("The updated agent keeps failing.")
            if self.updater.rollback():
                self.restart_self()
        delay = min(MAX_BACKOFF_S, 5 * 2**self.failures)
        self.start_at = now + delay
        log(f"Agent failed with code {code}. Starting it again in {delay}s.")

    def reboot_if_due(self) -> None:
        if not self.reboot_after or uptime() < self.reboot_after:
            return
        log("Scheduled reboot")
        self.stop_agent()
        if sys.platform == "win32":
            command = ["shutdown", "/r", "/t", "1"]
        else:
            command = ["sudo", "-n", "reboot"]
        result = subprocess.run(command, capture_output=True, text=True, timeout=60)
        if result.returncode:
            log(f"Could not reboot, will try again in an hour: {result.stderr.strip()}")
            self.reboot_after = uptime() + 3600
        else:
            self.stopping.wait(120)

    def step(self) -> None:
        self.watch_agent()
        if time.monotonic() >= self.next_update:
            self.next_update = time.monotonic() + UPDATE_INTERVAL_S
            if self.updater.update():
                self.restart_self()
            self.reboot_if_due()

    def run(self) -> None:
        schedule = f"every {self.reboot_after / 3600:g} hours" if self.reboot_after else "off"
        log(f"Project: {self.root}. Scheduled reboot: {schedule}.")
        while not self.stopping.is_set():
            try:
                self.step()
            except Exception as e:
                log(f"Launcher error: {type(e).__name__}: {e}")
                self.stopping.wait(10)
            self.stopping.wait(1)
        log("Stopping")
        self.stop_agent()


def main() -> None:
    launcher = Launcher()
    for name in ("SIGTERM", "SIGINT"):
        signal.signal(getattr(signal, name), lambda *_: launcher.stopping.set())
    launcher.run()


if __name__ == "__main__":
    main()
