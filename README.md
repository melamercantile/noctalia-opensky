# Opensky for Noctalia

A plugin for the [Noctalia](https://github.com/noctalia-dev/noctalia) shell that puts the desktop agent
[Opensky](https://github.com/saadkamal/opensky) into the bar. See [opensky/README.md](opensky/README.md) for what it does
and what it needs.

## Install

```sh
noctalia msg plugins source add melamercantile git https://github.com/melamercantile/noctalia-opensky.git
noctalia msg plugins enable melamercantile/opensky
```

Then add the widget **Opensky** to your bar in the settings of Noctalia.

## How it works

The plugin contains no code of Opensky and changes nothing in it. It uses the documented command-line program of Opensky,
[`opensky-cli`](https://github.com/saadkamal/opensky/blob/main/docs/cli.md):

| File | Task |
| --- | --- |
| `bar.luau`, `panel.luau`, `message.luau` | The icon and the two panels |
| `service.luau` | Starts `bridge.js` and turns its events into the state of the panels |
| `bridge.js` | Runs `opensky-cli`, and lets a person answer its questions in a panel instead of a terminal |
| `hyprland.js` | Gives Opensky one display, and gives the keyboard back to the window below the panel |
| `extras.js` | Screenshots, recordings and the instructions of the person |
| `voice.js` | Records the microphone, and gives the sound to the speech program of Opensky |
| `corrections.js` | Corrects five faults of `opensky-cli` on Hyprland, until Opensky does it itself |
| `picture.js` | Draws the picture for each click in a question |

### Which functions belong here

`opensky-cli` changes rarely, but the code of the window of Opensky changes with nearly each release. So a function is in
the plugin only if it needs the command-line program, the speech program or a program of the system. All other functions
stay in the window of Opensky, and a button in the panel opens it. If `opensky-cli` gets a function of `extras.js` or
`voice.js`, remove it from the plugin.

## Test

The test needs no display, no AI and no network:

```sh
ELECTRON_RUN_AS_NODE=1 opensky tests/bridge.test.js
```

GitHub runs it for each change, and each Monday with the newest release of Opensky. If a new release does not fit the
plugin, the run fails and GitHub sends a mail.

## Release

1. Change `version` in `opensky/plugin.toml` and in `catalog.toml`.
2. Push to `main`.

Noctalia gets the newest `main` every six hours, so each push goes to the users. Use a branch for unfinished work.
