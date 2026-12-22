"""Mirrors the device's folder in Firebase Storage into shared/."""

from __future__ import annotations

import json
import os
import shutil
import threading
from pathlib import Path
from typing import Any, Iterable, Optional

from firebase_admin import storage

from .retry import with_retry
from .settings import SHARED_DIR, SYNC_DIR

# The console says when it changes a file. This finds files that arrived another way.
SYNC_INTERVAL_S = 5 * 60
RETRY_S = 10


class FileSyncer(threading.Thread):
    """Downloads new and changed files, and removes ones deleted from Storage.

    Only files that came from Storage are ever removed. Programs in shared/ can
    keep their own models, logs and backups next to the synced files.
    """

    def __init__(self, device_id: str, local: Path = SHARED_DIR, state: Path = SYNC_DIR):
        super().__init__(name="file-sync", daemon=True)
        self.prefix = f"agents/{device_id}/shared/"
        self.local = local
        self.state = state
        self.manifest = state / "files.json"
        self.first_pass = threading.Event()
        self._stop_event = threading.Event()
        self._wake = threading.Event()
        self.local.mkdir(parents=True, exist_ok=True)
        self.state.mkdir(parents=True, exist_ok=True)
        self._tracked = self._load_manifest()

    def stop(self) -> None:
        self._stop_event.set()
        self._wake.set()

    def sync_soon(self) -> None:
        self._wake.set()

    def run(self) -> None:
        bucket = storage.bucket()
        failures = 0
        while not self._stop_event.is_set():
            # Cleared before listing, so a change during a pass causes another one.
            self._wake.clear()
            blobs = with_retry(
                lambda: list(bucket.list_blobs(prefix=self.prefix)),
                max_retries=3,
                max_delay=5.0,
                operation_name="list shared files",
                suppress_final_error=True,
                should_stop=self._stop_event.is_set,
            )
            if blobs is None:
                failures += 1
                if failures == 1 or failures % 10 == 0:
                    print(f"File sync: network unavailable (failure #{failures}), will retry.")
                self._wake.wait(min(SYNC_INTERVAL_S, RETRY_S * 2 ** min(failures, 5)))
                continue
            if failures:
                print("File sync: network restored.")
                failures = 0
            try:
                self.sync(blobs)
            except Exception as e:
                print(f"File sync error: {type(e).__name__}: {e}")
            self.first_pass.set()
            self._wake.wait(SYNC_INTERVAL_S)

    def sync(self, blobs: Iterable[Any]) -> None:
        remote = {}
        for blob in blobs:
            name = os.path.basename(blob.name)
            if name and name not in (".", ".."):
                remote[name] = blob

        for name, blob in remote.items():
            self._download_if_newer(name, blob)

        present = {p.name for p in self.local.iterdir() if p.is_file()}
        if self._tracked is None:
            # First run with a manifest. Adopt what Storage has and leave the rest alone.
            self._tracked = set()
        for name in sorted((self._tracked & present) - remote.keys()):
            print(f"Deleted in Storage, removing: {name}")
            try:
                (self.local / name).unlink()
            except OSError as e:
                print(f"Could not remove {name}: {e}")
        self._save_manifest((present | self._tracked) & remote.keys())

    def _download_if_newer(self, name: str, blob: Any) -> None:
        # Write through symlinks, and never touch a folder with the same name.
        target = Path(os.path.realpath(self.local / name))
        if target.is_dir():
            return
        modified = blob.updated.timestamp()
        if target.exists() and modified <= target.stat().st_mtime:
            return

        print(f"Downloading {name}")
        partial = self.state / f"{name}.part"

        def download() -> bool:
            blob.download_to_filename(str(partial))
            return True

        if not with_retry(
            download,
            operation_name=f"download {name}",
            suppress_final_error=True,
            should_stop=self._stop_event.is_set,
        ):
            partial.unlink(missing_ok=True)
            return
        os.utime(partial, (modified, modified))
        if target.exists():
            shutil.copymode(target, partial)
        # Swap the finished file in, so a dropped connection never leaves half a script.
        shutil.move(str(partial), str(target))

    def _load_manifest(self) -> Optional[set[str]]:
        try:
            return set(json.loads(self.manifest.read_text(encoding="utf-8")))
        except (OSError, ValueError, TypeError):
            return None

    def _save_manifest(self, names: set[str]) -> None:
        if names == self._tracked and self.manifest.exists():
            return
        self._tracked = names
        partial = self.manifest.with_suffix(".part")
        partial.write_text(json.dumps(sorted(names)), encoding="utf-8")
        os.replace(partial, self.manifest)
