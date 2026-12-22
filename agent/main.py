"""DontPortForward agent. Started by wrapper/launcher.py from this directory."""

import os
import signal
import threading
import warnings

import firebase_admin
from firebase_admin import credentials, firestore

from dpf import __version__, settings
from dpf.device import Device

# google-crc32c has no C extension on some platforms. The Python version is fine.
warnings.filterwarnings("ignore", message="As the c extension couldn't be imported")


def connect() -> firestore.client:
    project = os.getenv("NEXT_PUBLIC_FIREBASE_PROJECT_ID")
    bucket = os.getenv("NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET")
    for name, value in (("PROJECT_ID", project), ("STORAGE_BUCKET", bucket)):
        if not value:
            print(f"Warning: NEXT_PUBLIC_FIREBASE_{name} is not set. See docs/setup.md.")

    key = settings.AGENT_DIR / "serviceAccountKey.json"
    if key.exists() and not os.getenv("GOOGLE_APPLICATION_CREDENTIALS"):
        credential = credentials.Certificate(str(key))
    else:
        credential = credentials.ApplicationDefault()
    firebase_admin.initialize_app(credential, {"projectId": project, "storageBucket": bucket})
    return firestore.client()


def main() -> None:
    loaded = settings.load_environment()
    settings.protect_secrets()
    print(f"DontPortForward agent {__version__} (settings from {loaded or 'the environment'})")
    device = Device(settings.device_id(), connect())
    for name in ("SIGTERM", "SIGINT"):
        # Leave the signal handler quickly. Stopping commands takes a few seconds.
        signal.signal(getattr(signal, name), lambda *_: threading.Thread(target=device.shutdown).start())
    if settings.api_enabled():
        # Imported here because FastAPI takes more time and memory than the rest of the agent.
        from dpf import api

        threading.Thread(target=api.start, name="api-start", daemon=True).start()
    device.run()
    # Shutdown exits the process once every command has stopped.
    threading.Event().wait(30)


if __name__ == "__main__":
    main()
