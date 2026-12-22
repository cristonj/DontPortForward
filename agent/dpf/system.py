"""What the device reports about itself."""

from __future__ import annotations

import os
import platform
import socket
import subprocess
import threading
import time
from typing import Any, Callable, Optional

import psutil

from .settings import AGENT_DIR


class _Cached:
    """Remember a slow probe so heartbeats stay cheap on a small device."""

    def __init__(self, probe: Callable[[], Any], ttl: float):
        self._probe, self._ttl = probe, ttl
        self._lock = threading.Lock()
        self._value: Any = None
        self._expires = 0.0

    def __call__(self) -> Any:
        with self._lock:
            if time.monotonic() >= self._expires:
                # Keep the last good answer when a probe fails.
                self._value = self._probe() or self._value
                self._expires = time.monotonic() + self._ttl
            return self._value


def _probe_ip() -> Optional[str]:
    """Ask the routing table for the outbound address. Sends no packets."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.settimeout(1)
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return None


def _probe_git() -> Optional[dict[str, Any]]:
    def git(*args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=AGENT_DIR, capture_output=True, text=True, timeout=15, check=True
        ).stdout.strip()

    try:
        return {
            "branch": git("rev-parse", "--abbrev-ref", "HEAD"),
            "commit": git("rev-parse", "--short", "HEAD"),
            # Credentials and scratch files are untracked. Only edits to the code count.
            "is_dirty": bool(git("status", "--porcelain", "--untracked-files=no")),
            "last_commit_date": git("log", "-1", "--format=%cd", "--date=iso"),
        }
    except (OSError, subprocess.SubprocessError):
        return None


_ip = _Cached(_probe_ip, 300)
git_info = _Cached(_probe_git, 300)


def ip_address() -> str:
    return _ip() or "127.0.0.1"


def stats() -> dict[str, float]:
    try:
        disk = psutil.disk_usage(os.path.abspath(os.sep))
        return {
            "cpu_percent": psutil.cpu_percent(interval=None),
            "memory_percent": psutil.virtual_memory().percent,
            "disk_percent": disk.percent,
            "disk_free": disk.free,
            "disk_total": disk.total,
            "boot_time": psutil.boot_time(),
        }
    except (OSError, psutil.Error):
        return {}


def status() -> dict[str, Any]:
    return {
        "hostname": platform.node(),
        "platform": platform.system(),
        "release": platform.release(),
        "version": platform.version(),
        "ip": ip_address(),
        "stats": stats(),
        "git": git_info(),
    }


def reboot() -> None:
    command = ["shutdown", "/r", "/t", "1"] if os.name == "nt" else ["sudo", "-n", "reboot"]
    subprocess.run(command, check=True, capture_output=True, text=True, timeout=30)
