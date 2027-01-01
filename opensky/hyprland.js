// What the bridge needs from Hyprland: one display for Opensky, the active window and
// the pointer. The dispatchers are Lua expressions, as in Opensky itself.
"use strict";

const { execFile } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { promisify } = require("node:util");

// The layer names of a Noctalia panel: attached to the bar, or floating.
const PANEL = /^noctalia-(attached-)?panel$/;
// A person can open a panel during a request. Opensky waits this long until it closes.
const PANEL_MS = 60_000;

async function run(...args) {
  try {
    return (await promisify(execFile)("hyprctl", args, { timeout: 5000 })).stdout;
  } catch {
    throw Error("Hyprland does not answer.");
  }
}

const hasPanel = ({ levels = {} } = {}) =>
  Object.values(levels)
    .flat()
    .some(({ namespace }) => PANEL.test(namespace));

function middleOf(x, y, width, height) {
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
}

const targetOf = ({ address, at, size }) => ({
  address,
  middle: middleOf(...at, ...size),
});

function createDesktop({ hyprctl = run, panelMs = PANEL_MS } = {}) {
  let display = {}; // the name and the number of the display of the request

  const read = async (what) => JSON.parse(await hyprctl("-j", what));
  const cursor = () => read("cursorpos");
  const movePointer = ({ x, y }) =>
    dispatch(`hl.dsp.cursor.move({ x = ${x}, y = ${y} })`);

  // Hyprland reports a problem only as a text, for example without a Lua configuration.
  async function dispatch(command) {
    const reply = (await hyprctl("dispatch", command)).trim();
    if (reply !== "ok") throw Error("Hyprland: " + reply);
  }

  function select(monitors) {
    const found = monitors.find(({ name }) => name === display.name);
    if (!found) throw Error("The display with the panel is gone. Ask again.");
    return found;
  }
  const monitor = async () => select(await read("monitors"));

  // The active window, if it is on that display.
  async function activeWindow() {
    const window = await read("activewindow");
    return window.address && window.monitor === display.id
      ? targetOf(window)
      : null;
  }

  const panelIsOpen = async () => hasPanel((await read("layers"))[display.name]);

  // A request belongs to the display where the panel is open. If the person already closed
  // the panel, it belongs to the display with the focus.
  async function selectDisplay() {
    const layers = await read("layers");
    const monitors = await read("monitors");
    const selected =
      monitors.find(({ name }) => hasPanel(layers[name])) ??
      monitors.find(({ focused }) => focused);
    display = { name: selected?.name, id: selected?.id };
  }

  async function panelIsGone(signal) {
    const end = Date.now() + panelMs;
    while (await panelIsOpen()) {
      if (signal?.aborted) throw Error("Cancelled");
      if (Date.now() > end)
        throw Error("The panel is still open. Close it, and ask again.");
      await sleep(50);
    }
  }

  // The visible windows of that display, the last used one first. A request is never for the
  // window of Opensky itself.
  async function windows() {
    const { activeWorkspace, specialWorkspace } = await monitor();
    const shown = [activeWorkspace.id, specialWorkspace?.id];
    return (await read("clients"))
      .filter(
        ({ class: program, monitor, mapped, hidden, pinned, workspace }) =>
          program !== "opensky" &&
          monitor === display.id &&
          mapped &&
          !hidden &&
          (pinned || shown.includes(workspace.id)),
      )
      .sort((a, b) => a.focusHistoryID - b.focusHistoryID);
  }

  // The window for a request. The active window can be on a different display.
  async function lastWindow() {
    const [window] = await windows();
    return window ? targetOf(window) : null;
  }

  // Is this point on a window, and not on the bar or on the desktop?
  async function onWindow({ x, y }) {
    return (await windows()).some(
      ({ at, size }) =>
        x >= at[0] && y >= at[1] && x < at[0] + size[0] && y < at[1] + size[1],
    );
  }

  // Gives the keyboard to a window and puts the pointer at `place`. If a different window
  // takes the keyboard there, the pointer goes to the middle of the correct window. The
  // pointer always gets a new position, because Hyprland sends a scroll to the last one.
  async function focus(window, place = window.middle) {
    for (const point of [place, window.middle]) {
      await dispatch(`hl.dsp.focus({ window = "address:${window.address}" })`);
      await movePointer(point);
      if ((await activeWindow())?.address === window.address) return;
    }
  }

  // Before a request, `window` gets the keyboard back from the panel. The pointer goes to
  // it from the bar, because a scroll on the bar does something else. `action` is the
  // built-in command. A click means the place of the pointer, so nothing changes before it.
  async function prepare(window, action, signal) {
    await panelIsGone(signal);
    if (action.includes("click")) return;
    const place = await cursor();
    if (!(await onWindow(place))) {
      if (window) return focus(window);
      const { x, y, width, height, scale, transform } = await monitor();
      const size = [width / scale, height / scale];
      return movePointer(middleOf(x, y, ...(transform % 2 ? size.reverse() : size)));
    }
    if (action === "scroll" || !window) return;
    if ((await activeWindow())?.address !== window.address)
      await focus(window, place);
  }

  // Opensky refuses to work with more than one display on Hyprland, because a picture must
  // never show a second one by accident. Thus it gets only the display with the panel, and
  // no picture while a panel is open there. Without an active window, it does not type: that
  // is so for a window on a different display, and for an open panel, which has the keyboard.
  function oneDisplay(exec) {
    return async (file, args, ...rest) => {
      if (file === "grim")
        await panelIsGone(rest.find((option) => option instanceof AbortSignal));
      const out = await exec(file, args, ...rest);
      if (file !== "hyprctl" || args[0] !== "-j") return out;
      const answer = JSON.parse(out);
      if (args[1] === "monitors") return JSON.stringify([select(answer)]);
      if (args[1] === "activewindow")
        return answer.monitor === display.id && !(await panelIsOpen()) ? out : "{}";
      return out;
    };
  }

  return {
    activeWindow,
    cursor,
    displayName: () => display.name,
    focus,
    lastWindow,
    movePointer,
    oneDisplay,
    panelIsGone,
    prepare,
    selectDisplay,
  };
}

module.exports = { createDesktop };
