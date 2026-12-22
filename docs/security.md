# Security

DontPortForward runs any command you send it, as the user who started the agent. Treat access to it like SSH access.

## Who can do what

| | Access |
| --- | --- |
| Accounts in a device's `ALLOWED_EMAILS` | Run commands, read output, change files and settings on that device |
| Other signed-in accounts | Nothing |
| The service account key | Every device in the Firebase project |
| Anyone who can push to the branch a device follows | Every device that follows it |

[`firestore.rules`](../firestore.rules) and [`storage.rules`](../storage.rules) enforce the first two on Google's servers, not in the browser. They are tested on every change. The console cannot edit who has access or alter results. Only the device sets its list, from its own `ALLOWED_EMAILS`.

## What to protect

- **The service account key.** It skips the rules. Keep it on your devices only. The agent makes the key and `web/.env.local` readable by its own user. If one leaks, delete it in Google Cloud and create another.
- **Your Google accounts.** Use two-step verification for each account in `ALLOWED_EMAILS`.
- **Your fork.** Devices install what lands on their branch. Protect it and review pull requests.
- **The user that runs the agent.** Commands have its permissions. Avoid root.

Commands and their output are stored in your Firestore database until you delete them. Avoid printing secrets. **Clear history** deletes finished commands.

`NEXT_PUBLIC_` Firebase values are in the console's public code. They identify the project and do not grant access.

## Network

The device opens no ports. The [local API](protocol.md#local-api) is off until something uses it, accepts connections from the device only and refuses requests from websites.

## Report a problem

Use [a private report](https://github.com/cristonj/DontPortForward/security/advisories/new) instead of a public issue.
