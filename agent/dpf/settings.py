"""Paths, environment and the settings a device can change from the console."""

from __future__ import annotations

import os
import platform
from pathlib import Path
from typing import Any, Optional

from dotenv import load_dotenv

AGENT_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = AGENT_DIR.parent
# Commands run from AGENT_DIR and refer to files as "shared/<name>".
SHARED_DIR = AGENT_DIR / "shared"
# Partial downloads and the list of synced files. Kept out of SHARED_DIR.
SYNC_DIR = AGENT_DIR / ".sync"

# name: (default, minimum, maximum)
LIMITS = {
    "polling_rate": (30, 1, 600),
    "heartbeat_interval": (60, 10, 3600),
    "max_output_chars": (50_000, 1_000, 500_000),
}


def load_environment() -> Optional[Path]:
    """Load web/.env.local, else web/.env, else a .env found from here.

    Real environment variables win. Commands inherit this environment, so never
    add names here that a script could mistake for its own configuration.
    """
    for name in (".env.local", ".env"):
        path = ROOT_DIR / "web" / name
        if path.exists():
            load_dotenv(dotenv_path=path)
            return path
    load_dotenv()
    return None


def device_id() -> str:
    return os.getenv("DEVICE_ID") or platform.node()


def allowed_emails() -> list[str]:
    return [e.strip() for e in os.getenv("ALLOWED_EMAILS", "").split(",") if e.strip()]


def api_enabled() -> bool:
    return bool(os.getenv("DPF_API_HOST") or os.getenv("DPF_API_PORT"))


def protect_secrets() -> None:
    """Keep other accounts on this device from reading keys stored in the project."""
    if os.name == "nt":
        return
    paths = [AGENT_DIR / "serviceAccountKey.json", ROOT_DIR / "web" / ".env.local", ROOT_DIR / "web" / ".env"]
    key = os.getenv("GOOGLE_APPLICATION_CREDENTIALS")
    if key and ROOT_DIR in Path(key).resolve().parents:
        paths.append(Path(key))
    for path in paths:
        try:
            if path.stat().st_mode & 0o077:
                path.chmod(0o600)
                print(f"Made {path.name} readable by this account only.")
        except FileNotFoundError:
            continue
        except OSError as e:
            print(f"Could not protect {path.name}: {e}")


def api_address() -> tuple[str, int]:
    return os.getenv("DPF_API_HOST") or "127.0.0.1", int(os.getenv("DPF_API_PORT") or 8000)


class DeviceConfig:
    """Settings stored on the device document.

    A bad value typed into the console must never take a remote device offline,
    so anything unusable is ignored and numbers are clamped to LIMITS.
    """

    def __init__(self) -> None:
        self._values = {key: default for key, (default, _, _) in LIMITS.items()}

    def __getattr__(self, name: str) -> int:
        try:
            return self.__dict__["_values"][name]
        except KeyError:
            raise AttributeError(name) from None

    def as_dict(self) -> dict[str, int]:
        return dict(self._values)

    def update(self, data: Optional[dict[str, Any]]) -> dict[str, int]:
        """Apply known settings from a device document and return what changed."""
        changed = {}
        for key, (_, low, high) in LIMITS.items():
            value = (data or {}).get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
                continue
            value = int(min(max(value, low), high))
            if value != self._values[key]:
                self._values[key] = changed[key] = value
        return changed
