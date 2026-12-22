# Protocol

An app with a service account can use a device by reading and writing these Firestore documents. Existing fields keep their meaning in new versions. A browser signed in with Google can do the same within the [rules](security.md).

## Device

`devices/{device ID}`

| Field | Written by | |
| --- | --- | --- |
| `hostname`, `platform`, `release`, `version`, `ip` | Agent | About the system |
| `agent_version` | Agent | Missing before 1.0 |
| `last_seen` | Agent | Time of the last status update |
| `stats` | Agent | `cpu_percent`, `memory_percent`, `disk_percent`, `disk_free`, `disk_total` and `boot_time` in seconds since 1970 |
| `git` | Agent | `branch`, `commit`, `is_dirty`, `last_commit_date` |
| `allowed_emails` | Agent | From `ALLOWED_EMAILS` |
| `heartbeat_interval`, `polling_rate`, `max_output_chars`, `startup_file` | You | [Settings](setup.md#settings). Numbers out of range are clamped. |
| `files_changed_at` | You | Set to the server time after changing files, so the agent looks at once |

`status` is always `online`. Use `last_seen` to tell whether a device is there.

## Commands

`devices/{device ID}/commands/{any ID}`

Add a document to run something:

```js
await device.collection("commands").add({
  type: "shell",
  command: "uptime",
  status: "pending",
  created_at: FieldValue.serverTimestamp(),
});
```

| `type` | |
| --- | --- |
| `shell` | Run `command` in the system shell, from the `agent` folder. Synced files are at `shared/`. |
| `restart` | Stop running commands and start the agent again |
| `reboot` | Reboot the device. Needs 1.0. |
| `api` | Call the [local API](#local-api) with `method`, `endpoint` and `body` |

`status` goes from `pending` to `processing`, then to `completed` or `cancelled`. A command that ends within a quarter of a second skips `processing`. A result has:

| Field | |
| --- | --- |
| `output`, `error` | The end of each stream, up to `max_output_chars`. Missing when empty. |
| `output_lines`, `error_lines` | How many lines there were in all |
| `return_code` | Exit code. Negative on Linux and macOS when a signal ended it. |
| `started_at` | Missing when `processing` was skipped |
| `last_activity`, `completed_at` | |
| `is_startup` | `true` for the startup file |

A restarted agent never runs what the previous one left behind. It marks `pending` commands `cancelled` and `processing` commands `completed`, with `error` set to `Agent restarted`.

### While it runs

Update the command document to control it.

- `kill_signal: true` stops the command and everything it started.
- `output_request: { seconds: 60, request_id: "unique" }` asks for the last 60 seconds of output. The agent replaces `output` and `error`, then removes `output_request`. Add `max_chars` to receive less.

Ask only while someone is looking. A few seconds between requests is plenty.

## Files

Files in Storage under `agents/{device ID}/shared/` are copied to `agent/shared/` on the device. Set `files_changed_at` after a change. Without it, the agent notices within five minutes.

The agent deletes a local file only if it came from Storage and was deleted there. Programs can keep their own files and folders in `shared/`. A newer local file is not replaced by an older one in Storage.

## Local API

Programs on the device can use an HTTP API at `http://127.0.0.1` when `DPF_API_PORT` is set. An `api` command starts it on port 8000 otherwise. With it running, `/docs` lists every request.
