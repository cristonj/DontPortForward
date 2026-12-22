# Setup

Set up Firebase and the console once. Then repeat [the agent steps](#3-start-the-agent) on every device.

Fork the repository first. Devices update themselves from the copy they were cloned from, so it should be one you control.

## 1. Create the Firebase project

1. Create a project in the [Firebase console](https://console.firebase.google.com/).
2. Create a **Firestore** database and a **Storage** bucket. Storage needs the Blaze plan. Set a budget alert if you add a card.
3. In **Authentication**, turn on **Google** and leave the other providers off.
4. In **Project settings**, add a web app and keep its configuration open for the next step.
5. In **Project settings → Service accounts**, generate a private key for the agent. Anyone with this file controls every device in the project.
6. Publish the rules from the root of the repository.

   ```bash
   npx firebase-tools login
   npx firebase-tools deploy --only firestore:rules,storage --project your-project-id
   ```

   Allow Storage to read Firestore if it asks. The rules use the device's list of allowed emails.

## 2. Host the console

Copy [`web/.env.example`](../web/.env.example) to `web/.env.local` and fill in the web app configuration.

On Netlify, import your fork and add the same `NEXT_PUBLIC_` variables. [`netlify.toml`](../netlify.toml) has the rest. Any host that runs Next.js will do.

Add the address of the site to **Authentication → Settings → Authorized domains** in Firebase.

## 3. Start the agent

On the device:

```bash
git clone https://github.com/YOU/DontPortForward.git
cd DontPortForward
python3 -m pip install -r agent/requirements.txt
```

Save the private key as `agent/serviceAccountKey.json`. Create `web/.env.local` with the settings the agent needs:

```bash
NEXT_PUBLIC_FIREBASE_PROJECT_ID=your-project-id
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=your-project-id.firebasestorage.app
ALLOWED_EMAILS=you@example.com,friend@example.com
DEVICE_ID=cabin-pi
```

Then start it:

```bash
python3 wrapper/launcher.py
```

The device appears in the console for the accounts in `ALLOWED_EMAILS`.

### Start at boot

On Linux with systemd, copy [`dpf.service`](dpf.service) to `/etc/systemd/system/`, change the user and paths, then run:

```bash
sudo systemctl enable --now dpf
journalctl -u dpf -f
```

On Windows, add a Task Scheduler task that runs `wrapper\launcher.py` at startup. On macOS, use a launchd agent.

**Reboot device** in the console needs a user who can run `sudo -n reboot`.

## Settings

Change these in **Settings** in the console. They apply without a restart.

| Setting | Default | |
| --- | --- | --- |
| Startup file | None | A file in `shared/` that runs each time the agent starts |
| Status updates | 60 s | How often the device reports that it is online |
| Backup check | 30 s | How often the agent checks its connection and retries unsent results |
| Output limit | 50,000 | Characters kept for each command |

These are environment variables on the device. Put them in `web/.env.local` and restart the launcher.

| Variable | Default | |
| --- | --- | --- |
| `ALLOWED_EMAILS` | | Google accounts that can use this device, separated by commas |
| `DEVICE_ID` | Host name | Must be different on every device |
| `GOOGLE_APPLICATION_CREDENTIALS` | `agent/serviceAccountKey.json` | Path to the private key |
| `DPF_REBOOT_HOURS` | Off | Reboot the device after this many hours of uptime |
| `DPF_API_PORT` | Off | Start the [local API](protocol.md#local-api) on this port |
| `DPF_API_HOST` | `127.0.0.1` | Address of the local API. Other addresses expose it to the network without a login. |

## Updates

The launcher checks your fork every minute and installs new commits on the branch you cloned. It stops running commands, starts the new agent and runs the startup file again. It leaves the device alone if you changed tracked files there or the branch has diverged.

A lock left by a power cut during an update is removed after an hour. If a new version fails to start three times, the launcher returns to the previous one and waits for a newer commit.

New Python packages are not installed for you. Run `pip install -r agent/requirements.txt` on the device before you push a change that needs one.

### From versions before 1.0

- Devices no longer reboot every 24 hours. Set `DPF_REBOOT_HOURS=24` to keep that.
- The local API no longer starts by default or listens on the network. Set `DPF_API_PORT=8000` if a program on the device uses it.
- `ALLOWED_EMAILS` is no longer used by the console. Remove it from your host.
- Publish the new rules after the new console is live. They refuse some things the old one did.
