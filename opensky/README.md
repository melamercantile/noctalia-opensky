# Opensky

Ask the desktop agent [Opensky](https://github.com/saadkamal/opensky) from the bar, without its floating window. You
type a request in a panel, and a second panel asks you before the AI clicks or types.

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

The setting **Program** tells the plugin how to start Opensky:

| Your copy of Opensky | Program |
| --- | --- |
| AUR package `opensky-bin` or `opensky` | `opensky` (the default) |
| `.tar.gz` | The full path of the file `opensky` in the unpacked folder |
| AppImage | The full path of the AppImage. It needs FUSE 2 (`fuse2` on Arch Linux). If that does not start, unpack it with `--appimage-extract`, and use the full path of `squashfs-root/opensky`. |

## Usage

Enable the plugin, and add the widget **Opensky** to your bar in the settings of Noctalia.

- **Left click** on the icon opens the panel. Type a request and press Enter. The panel closes, and Opensky works on the
  display where the panel was.
- If the AI wants to click or type, the second panel shows every step, and a picture with a cross for each click.
  **Allow** sends the steps. **Refuse**, **Stop**, or no answer within 24 seconds sends nothing.
- The answer opens in the second panel and closes by itself. A left click on the icon shows it again.
- **To stop a request**, move the mouse, do a **right click** on the icon, or use a shortcut. So leave the mouse where it
  is while Opensky works.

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

These commands open the panel and stop a request:

```sh
noctalia msg panel-toggle melamercantile/opensky:panel
noctalia msg plugin melamercantile/opensky:link all stop
```

For example, as shortcuts in `hyprland.lua`:

```lua
hl.bind("SUPER + O", hl.dsp.exec_cmd("noctalia msg panel-toggle melamercantile/opensky:panel"))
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

## Notes

- **Approval:** Opensky itself decides what needs your approval: each click, all typing, and each key that can change
  something. It does **not** ask before it scrolls, moves the pointer, opens a program, or presses Tab, Escape, an arrow
  key, Home, End, Page Up, Page Down, or Ctrl with L, F, T, A, =, - or a digit. A command that you type yourself, such as
  `click`, runs at once.
- **Privacy:** Your request and pictures of the display go to the AI that you choose. Only the display where you asked is
  in the pictures, and never a panel of Noctalia. With `none`, no AI gets
  anything, even if your environment has a key such as `OPENROUTER_API_KEY`.
- **API key:** Noctalia keeps it as plain text in its settings file. The plugin never writes it to a log, a file or a
  command line, and the programs that Opensky opens do not get it.
- **Files:** The pictures of a question are in `$XDG_RUNTIME_DIR` until you answer.
- **Connection:** `bridge.js` runs inside Opensky, without a window. The panels talk to it on `127.0.0.1` with a random
  key. It ends after 10 minutes without a request.
- **Limits:** One request at a time. Opensky compares the place of a click before and after your answer, so a click on a
  video or an animation stops with “The target changed”. Voice, workflows and marks on the screen need the window of
  Opensky.
