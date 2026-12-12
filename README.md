# Meme Mixer Bridge

Connect Meme Mixer on Android to **Codex** or **Claude Code** on your computer. The bridge runs while you create and displays a private QR code for your phone.

**[Download Meme Mixer Bridge (.zip)](https://github.com/peace-bi/meme-mixer-bridge/releases/latest/download/meme-mixer-bridge.zip)** · [Release notes](https://github.com/peace-bi/meme-mixer-bridge/releases/latest) · [SHA-256 checksum](https://github.com/peace-bi/meme-mixer-bridge/releases/latest/download/SHA256SUMS)

**Reading on your phone?** Open **github.com/peace-bi/meme-mixer-bridge** on the computer where you use your agent. Keep your phone handy for the last step.

Choose [setup with your agent](#set-up-with-your-agent) or [manual setup](#set-up-manually). Already have a QR code on your computer? [Pair your phone](#pair-your-phone).

## Before you start

| If you use | What you need to create images and GIFs |
| --- | --- |
| [Codex CLI](https://developers.openai.com/codex/cli/) | A signed-in account with image generation available. |
| [Claude Code](https://code.claude.com/docs/en/quickstart) | A signed-in account and a [local image generator](#claude-code-image-setup). Without a generator you can still ask for captions. |

Your computer must stay awake while you create. AI requests can use your account allowance. Review [what gets shared](#privacy-and-control) before connecting.

## Set up with your agent

Open a desktop coding agent that can work with local files. Paste the prompt below. The agent can download the ZIP for you. Review any installation it proposes and handle sign-in yourself.

```text
Help me set up Meme Mixer Bridge v0.9.4 on this computer.
Ask whether I want Codex or Claude Code and where to put the bridge.
Download only these two release files:
https://github.com/peace-bi/meme-mixer-bridge/releases/download/v0.9.4/meme-mixer-bridge.zip
https://github.com/peace-bi/meme-mixer-bridge/releases/download/v0.9.4/SHA256SUMS
Compare the ZIP's SHA-256 with the matching entry in SHA256SUMS.
Stop if they differ. Extract into a new folder without overwriting my files.
Check for Node.js 22+, Tailcat (target version v0.8.0), and my chosen CLI.
Explain missing tools and ask before installing anything from official sources.
Let me sign in myself. Claude Code also needs a local generator for images.
Do not change firewall settings, set up auto-start, or run the pairing command.
Show the exact command to enter the extracted bridge folder and run
node pair.mjs in my own terminal. Never ask for my QR code or pairing code.
```

When setup finishes, [start the bridge](#start-the-bridge) in your own terminal. That keeps your pairing credentials out of the agent conversation.

## Set up manually

### 1. Download and extract the ZIP

On your computer, click **[Download Meme Mixer Bridge](https://github.com/peace-bi/meme-mixer-bridge/releases/latest/download/meme-mixer-bridge.zip)**. The file is named `meme-mixer-bridge.zip`. The release ZIP already includes QR support. GitHub's automatic **Source code** archives require an extra install step.

Check your browser’s **Downloads** list if you can’t find the file. To verify it before extracting, compare the SHA-256 printed by the command for your system with the [published checksum](https://github.com/peace-bi/meme-mixer-bridge/releases/latest/download/SHA256SUMS). Run the command from the download location. If they differ, stop and download both files from the same release.

| System | Check the download | Extract it |
| --- | --- | --- |
| macOS | `shasum -a 256 meme-mixer-bridge.zip` | Double-click the ZIP in Finder. |
| Windows | `Get-FileHash .\\meme-mixer-bridge.zip -Algorithm SHA256` in PowerShell | Right-click the ZIP and choose **Extract All**. |
| Linux | `sha256sum meme-mixer-bridge.zip` | Right-click the ZIP and choose **Extract Here**. |

Inside the extracted files, find **`bridge`**. It contains **`pair.mjs`** and **`server.mjs`**. Keep the whole folder together.

### 2. Install the tools

1. Install [Node.js](https://nodejs.org/en/download) version 22 or later. An active LTS release is a good choice.
2. Install [Tailcat](https://github.com/tailscale/tailcat/blob/v0.8.0/INSTALL.md) on the computer. With Homebrew on Mac, run `brew install tailcat`. With Scoop on Windows, run `scoop install tailcat`. Linux and Windows downloads are available from [Tailcat releases](https://github.com/tailscale/tailcat/releases/tag/v0.8.0). This release targets Tailcat v0.8.0.
3. Install your chosen CLI from the [Codex](https://developers.openai.com/codex/cli/) or [Claude Code](https://code.claude.com/docs/en/quickstart) instructions above. Run `codex login` and choose ChatGPT sign-in, or run `claude` and complete sign-in. On Windows, the bridge looks for native `.exe` files.
4. Open a new terminal. Confirm both commands below print a version.

```sh
node --version
tailcat version
```

For Claude Code image generation, [configure your local generator](#claude-code-image-setup) in the terminal you will use for pairing.

## Start the bridge

Open a terminal in the **`bridge`** folder containing **`pair.mjs`**. On Windows, open that folder in File Explorer, type `powershell` in the address bar and press Enter. On macOS or Linux, type `cd ` with a trailing space in your terminal, drag the folder into the window and press Enter.

```sh
node pair.mjs
```

You should see a QR code and a text code starting with `mm1.`. **Keep the terminal open.** Both codes grant access to the bridge. Never post them in chat, screenshots or bug reports.

## Pair your phone

1. In Meme Mixer on Android, tap **Mimo → Connect → Tailcat**.
2. Tap **Scan pairing QR** and scan your own computer’s terminal. If scanning is unavailable, paste the complete `mm1.` code into the pairing field in the app.
3. Choose **Codex** or **Claude Code** and tap **Connect**. Once connected, tap **Done**.
4. Go back to your draft. Review your photos and joke, then tap **Make my meme** or **Make my GIF**.

The phone remembers the pairing while this bridge session remains available. After a restart, scan the new QR. A successful connection confirms the bridge responded. Image access and account limits depend on your provider.

## Privacy and control

- Pairing itself sends no photos. The pairing command starts a bridge on the computer’s loopback interface and uses [Tailcat](https://github.com/tailscale/tailcat#readme) for the encrypted connection to the phone.
- Your provider can receive your requests and draft text. Photo features such as joke suggestions, generation and editing also send selected images through the signed-in CLI. Claude Code sends a scene description to your local image generator. Your provider’s data policies and usage limits apply.
- Queued work lives in memory. The bridge drops uncollected results after 30 minutes. The CLI can keep its own files, including generated images.
- **To stop**, collect any finished work and press **Ctrl+C** in the pairing terminal. Closing the bridge drops pending jobs. **Forget pairing** clears the saved credentials on that phone. If a code was shared by mistake, stop the bridge immediately and restart it with a fresh code.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Cannot find `pair.mjs` | Extract the ZIP first. Check that your terminal is inside the folder containing `pair.mjs`. |
| `node` or `tailcat` missing | Install the missing tool, reopen your terminal and check its version. |
| Text code but no QR | Use the text code privately in the app, or extract the release ZIP again. Widen the terminal if the QR wraps. |
| Pairing timed out or disconnected | Wake the computer, check internet access on both devices and confirm the pairing terminal is still running. Scan again if you restarted it. |
| Port 4317 is busy | Check whether another copy is already running. Use its code or stop that copy before restarting. |
| Agent missing or signed out | Confirm the CLI works in the same terminal and sign in on the computer. Restart the bridge and scan the new QR. |
| Connected but cannot create images | Check Codex image access and limits, or configure Claude Code’s image generator. |

## Claude Code image setup

Claude Code can plan and write captions on its own. To generate images, start a local service with an OpenAI-compatible image generation endpoint on this computer. Set the endpoint and model in the pairing terminal before running `node pair.mjs`. The examples assume your service listens on port 4318. Replace the model name and port with your own.

**macOS or Linux**

```sh
export MEME_IMAGE_GENERATOR_URL=http://127.0.0.1:4318/v1/images/generations
export MEME_IMAGE_GENERATOR_MODEL=your-model-name
```

**Windows PowerShell**

```powershell
$env:MEME_IMAGE_GENERATOR_URL = "http://127.0.0.1:4318/v1/images/generations"
$env:MEME_IMAGE_GENERATOR_MODEL = "your-model-name"
```

The endpoint must accept `prompt`, `n`, `size`, `response_format` and the configured model, and return one base64 image in `data[0].b64_json`. The bridge accepts HTTP loopback addresses for this service.

## Build from source

For contributors using a source checkout on macOS or Linux, run the following from the repository root. The tests use mock agents. Packaging needs Python 3.9 or later.

```sh
npm ci --prefix bridge --ignore-scripts
node --test tests/*.test.mjs
python3 scripts/release.py
```

The build writes `dist/meme-mixer-bridge.zip` and `dist/SHA256SUMS`. From the source root, start pairing with `node bridge/pair.mjs`.

[Third-party notices](THIRD_PARTY_NOTICES.md)
