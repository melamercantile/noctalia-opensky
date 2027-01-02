# Opensky

Ask the desktop agent [Opensky](https://github.com/saadkamal/opensky) from the bar, without its floating window. You
type or say a request in a panel, and a second panel asks you before the AI clicks or types.

## Plugin

| Field | Value |
| --- | --- |
| ID | `melamercantile/opensky` |
| Entries | Bar widget: `bar`; panels: `panel`, `message`; service: `link` |

## Requirements

- Noctalia 5.8.0 or later.
- Hyprland 0.55 or later with a Lua configuration (`hyprland.lua`). Opensky moves the pointer with it. On a
  different compositor, the plugin only tells you that it needs Hyprland, because Opensky cannot control the others yet.
- `opensky` 0.9.17 or later. Its window does not have to be open: the plugin starts the command-line program that every
  copy of Opensky contains.
- `hyprctl` (a part of Hyprland), `grim`, `wlrctl` and `wtype` on `PATH`. Opensky takes pictures, clicks, scrolls and
  types with them.

For more functions, these are optional. Without them, the panel tells you what is missing:

| Function | Needs |
| --- | --- |
| Voice | `pw-record` (a part of PipeWire), and a copy of Opensky with its speech program: `opensky-bin`, the AppImage or the `.tar.gz`, from version 0.9.21 on |
| Screenshots | `wl-copy` (package `wl-clipboard`) |
| Recordings | `wf-recorder` |

To install the necessary programs:

| System | Commands |
| --- | --- |
| Arch Linux | `sudo pacman -S noctalia hyprland grim wtype`, and `wlrctl` and `opensky-bin` from the AUR |
| Fedora 44 | `sudo dnf copr enable lionheartp/Hyprland`, then `sudo dnf install --allowerasing noctalia-git hyprland grim wlrctl wtype`. The `noctalia` of Fedora itself was still 5.4.1 on 2027-01-01, which is too old. |
| openSUSE Tumbleweed | `sudo zypper install noctalia hyprland grim wlrctl wtype libgtk-3-0` |
| Ubuntu 26.10 | Noctalia from [its own repository](https://docs.noctalia.dev/noctalia/getting-started/installation/), then `sudo apt install hyprland grim wtype wlrctl`. The Hyprland of Ubuntu 26.04 is too old. |

The setting **Program** tells the plugin how to start Opensky:

| Your copy of Opensky | Program |
| --- | --- |
| AUR package `opensky-bin` or `opensky` | `opensky` (the default) |
| `.tar.gz` | The full path of the file `opensky` in the unpacked folder |
| AppImage | Unpack it: `chmod +x Opensky-*.AppImage`, then `./Opensky-*.AppImage --appimage-extract`. Use the full path of `squashfs-root/opensky`. |

The AppImage itself also works on some systems, with FUSE 2 (`fuse2` on Arch Linux, `fuse fuse-libs` on Fedora, `libfuse2
fuse` on openSUSE). It does not work on Ubuntu, because the AppImage adds an option there that the plugin cannot use.

If Opensky does not start, the panel shows the first error of the system, for example a library that is missing.

## Usage

Enable the plugin, and add the widget **Opensky** to your bar in the settings of Noctalia.

- **Left click** on the icon opens the panel. Type a request and press Enter. The panel closes, and Opensky works on the
  display where the panel was.
- If the AI wants to click or type, the second panel shows every step, and a picture with a cross for each click.
  **Allow** sends the steps. **Refuse**, **Stop**, or no answer within 24 seconds sends nothing.
- The answer opens in the second panel and closes by itself. A left click on the icon shows it again.
- **To stop a request**, move the mouse, do a **right click** on the icon, or use a shortcut. So leave the mouse where it
  is while Opensky works.

### Voice

Click the **microphone** in the panel, or use a shortcut, and speak. Opensky starts when you are quiet for 1.2 seconds, or
when you click **Done speaking**. The speech program of Opensky turns the sound into text on your computer, and the sound
goes nowhere else. The text is then a request like a typed one, so a wrong word can also start a wrong command.

On Linux, Opensky contains a small speech model. In a test with computer voices, it heard 15 of 16 short English requests
correctly, but only 8 of 14 Italian ones. Longer sentences work better than single words.

### Screenshots and recordings

`screenshot` copies the display to the clipboard. `record 5` records it for 5 seconds (1 to 15) without sound, into your
folder for videos. The AI can do both too, and asks you before a recording.

### The window of Opensky

The **window** button in the panel opens Opensky itself, for what this plugin does not have: workflows, live conversation,
marks on the screen, more AI services, “Hey Opensky” and approval by voice. It has its own settings. On Hyprland, it works
only with one active display, so the panel warns you first if you have more. The button gives Hyprland rules for this window until the next reload, and changes no file.

### Commands

Opensky understands [commands](https://github.com/saadkamal/opensky/blob/main/docs/commands.md) such as `scroll down` or
`open files` without an AI. For all other requests, choose an AI in the settings of the plugin.

### Which model

A click is correct only if the model gives positions on Opensky's scale from 0 to 1000. These models did the same tasks on
a test page through OpenRouter:

| Model | Result |
| --- | --- |
| `openai/gpt-6.1-terra` (the default) | All clicks were correct. |
| `deepseek/deepseek-v4.1-flash-1214` | Much cheaper. Most clicks were correct, but some were too low or too high. |
| `google/gemini-3.5-flash-lite` | Correct in a short test. |
| `google/gemini-3.1-flash-lite` | It repeated a click that already worked. |
| `anthropic/claude-haiku-5.5` | Good answers, but its click in a short test was at a wrong place. |

So look at the cross in the picture before you allow a click. OpenRouter also refuses a request if your credit does not
cover the longest possible answer of the model, even if the real answer costs much less.

### Shortcuts

These commands open the panel, start to listen, and stop a request:

```sh
noctalia msg panel-toggle melamercantile/opensky:panel
noctalia msg plugin melamercantile/opensky:link all voice
noctalia msg plugin melamercantile/opensky:link all stop
```

For example, as shortcuts in `hyprland.lua`:

```lua
hl.bind("SUPER + O", hl.dsp.exec_cmd("noctalia msg panel-toggle melamercantile/opensky:panel"))
hl.bind("SUPER + CTRL + O", hl.dsp.exec_cmd("noctalia msg plugin melamercantile/opensky:link all voice"))
hl.bind("SUPER + SHIFT + O", hl.dsp.exec_cmd("noctalia msg plugin melamercantile/opensky:link all stop"))
```

The second panel opens by itself. If you closed it during a question, a left click on the icon or this command opens it
again:

```sh
noctalia msg panel-toggle melamercantile/opensky:message
```

## Settings

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `program` | `file` | `opensky` | The command or the file that starts Opensky. |
| `provider` | `select` | `none` | The AI: `none`, `openrouter`, `ollama`, `chatgpt`, `vercel` or `custom`. For `chatgpt`, run `codex login` first. |
| `model` | `string` | empty | The model. Empty means the default model that Opensky has for the service. A `custom` service always needs one. |
| `api_key` | `string` (secret) | empty | The key for `openrouter`, `vercel` or `custom`. If it is empty, `OPENROUTER_API_KEY` or `AI_GATEWAY_API_KEY` from your environment is used for that service. |
| `address` | `string` | empty | The address of a `custom` service that is compatible with OpenAI. |
| `ask_first` | `bool` | on | The question before clicks, typing and recordings. If it is off, the AI also sends, buys and deletes without a question. |
| `instructions` | `string` | empty | A text that the AI gets with each request, at most 3000 characters. |
| `language` | `string` | empty | The language that you speak, for example `en` or `it`. Empty means the language of the system. |
| `slow` | `bool` | off | Moves the pointer slowly, so that you can follow it. |

## Notes

- **Approval:** Opensky itself decides what needs your approval: each click, all typing, and each key that can change
  something. It does **not** ask before it scrolls, moves the pointer, opens a program, or presses Tab, Escape, an arrow
  key, Home, End, Page Up, Page Down, or Ctrl with L, F, T, A, =, - or a digit. A command that you type yourself, such as
  `click`, runs at once.
- **Privacy:** Your request and pictures of the display go to the AI that you choose. Only the display where you asked is
  in the pictures, and never a panel of Noctalia. With `none`, no AI gets anything, even if your environment has a key such as `OPENROUTER_API_KEY`.
- **API key:** Noctalia keeps it as plain text in its settings file. The plugin never writes it to a log, a file or a
  command line, and the programs that Opensky opens do not get it.
- **Files:** The pictures of a question are in `$XDG_RUNTIME_DIR` until you answer.
- **Connection:** `bridge.js` runs inside Opensky, without a window. The panels talk to it on `127.0.0.1` with a random
  key. It ends after 10 minutes without a request.
- **Limits:** One request at a time. Opensky compares the place of a click before and after your answer, so a click on a
  video or an animation stops with “The target changed”. The places that the AI marks are a list below the answer.
