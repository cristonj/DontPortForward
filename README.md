<div align="center">

<img src="web/public/logo.svg" alt="" width="80">

# DontPortForward

**Run commands on your own computers from any browser, with no open ports.**

Built for a Raspberry Pi in a cabin whose hotspot cannot forward ports. Works on Linux, macOS and Windows.

**[Try the demo](https://dontportforward.netlify.app/demo)** · [Set it up](docs/setup.md) · [Security](docs/security.md) · [Contributing](CONTRIBUTING.md)

![The console with a script that keeps running, recent commands and their output](docs/images/console.png)

</div>

## How it works

```mermaid
flowchart LR
  browser["Browser<br>Web console"] <--> firebase["Your Firebase project<br>Firestore and Storage"]
  firebase <--> agent["Your device<br>Agent"]
```

Both sides only make outgoing connections, so the device needs no public address, open port or VPN. You own the Firebase project in the middle. The console adds a command to a queue in Firestore, the agent runs it and writes the result back.

## Highlights

**Answers quickly.** A short command takes about 0.2 seconds on a Raspberry Pi, plus your connection to Firebase.

**Built for bad internet.** Commands keep running when the connection drops, and their results are sent when it returns. Output of a running command stays on the device until someone looks at it.

**Scripts that stay up.** Pick a startup file and it runs whenever the device does. Stopping it also stops everything it started.

**Files.** Drop scripts into the browser, edit them there and run them with one click. They appear in `shared/` on the device within seconds.

**Updates itself, and undoes bad updates.** Push to your fork and each device pulls the change. If the new agent will not start, the device goes back to the last one that did.

**Works on a phone.** Install the console to your home screen. It suggests commands you have used before, so you type less.

<table>
<tr>
<td width="68%"><img src="docs/images/files.png" alt="Files with buttons to run them"></td>
<td><img src="docs/images/phone.png" alt="The console on a phone"></td>
</tr>
</table>

## Get started

You need a Google account, a device with Python 3.10 or newer and Git, and somewhere to host a Next.js site. Netlify works without changes.

1. Fork this repository.
2. Create a Firebase project and publish the rules.
3. Host the console.
4. Start the agent on each device.

**[The setup guide](docs/setup.md)** covers each step. Light use fits in Firebase's free quota, except that new projects need a billing account for Storage.

## Documentation

| | |
| --- | --- |
| [Setup](docs/setup.md) | Firebase, the console, the agent, starting at boot and every setting |
| [Security](docs/security.md) | Who can do what, and what to protect |
| [Protocol](docs/protocol.md) | Control a device from your own app |
| [Development](docs/development.md) | Running, testing and finding your way around the code |

## Contributing

Ideas and small fixes are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Icons come from [Shared Icons](https://github.com/cristonj/shared-icons).
