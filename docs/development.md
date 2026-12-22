# Development

## Console

Needs Node 22 or newer.

```bash
cd web
npm install
npm run dev
```

Open <http://localhost:3000/demo>. The demo runs the real interface on invented devices, so most work needs no Firebase project. For the rest, fill in `web/.env.local` as in [Setup](setup.md#2-host-the-console).

```bash
npm run lint
npm run typecheck
npm test
npm run test:rules   # Security rules in the Firebase emulators. Needs Java 21.
```

## Agent

Needs Python 3.10 or newer.

```bash
python -m venv .venv
. .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r agent/requirements.txt ruff

(cd agent && python -m unittest discover -t . -s tests)
(cd wrapper && python -m unittest test_launcher)
ruff check . && ruff format --check .
```

The tests use a stand-in for Firestore and real processes, and need no account. To try the agent with a real project, run `python agent/main.py` with its own `DEVICE_ID`. The launcher is only needed for updates.

## Where things are

| | |
| --- | --- |
| `agent/main.py` | Connects to Firebase and starts the agent |
| `agent/dpf/device.py` | Registration, heartbeats, the command queue and the startup file |
| `agent/dpf/executor.py` | Runs one command and reports its output |
| `agent/dpf/files.py` | Copies files from Storage |
| `agent/dpf/settings.py` | Environment, settings and their limits |
| `agent/dpf/api.py` | The optional local API |
| `wrapper/launcher.py` | Updates, restarts and rolls back the agent |
| `web/app/console/` | The console |
| `web/app/ui/` | Buttons, menus, dialogs and icons |
| `web/lib/backend/` | The Firebase and demo versions of everything the console reads and writes |
| `firestore.rules`, `storage.rules` | Who can read and write what |

## Before you change something

- **Merging to `main` updates every device that follows it within a minute.** Test agent and launcher changes on a real device first.
- Other apps write [the documents](protocol.md) directly. Add fields freely. Do not rename or repurpose them.
- The launcher is the one part you cannot fix from afar. It uses only the standard library and Git, and should stay small.
- A new Python package does not install itself on existing devices. The agent must still start without it.
- Devices may be on slow or metered connections. Send data when someone needs it, not on a timer.
