// What the bridge needs from Hyprland: one display for Opensky, the active window and
// the pointer. The dispatchers are Lua expressions, as in Opensky itself.
"use strict";

const { execFile } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { promisify } = require("node:util");

// The layer name of a Noctalia panel that is attached to the bar.
const PANEL = "noctalia-attached-panel";

const run = async (...args) =>
  (await promisify(execFile)("hyprctl", args, { timeout: 5000 })).stdout;

function createDesktop({ hyprctl = run } = {}) {
  // The display where the person opened the panel.
  let display = "";

  const read = async (what) => JSON.parse(await hyprctl("-j", what));
  const cursor = () => read("cursorpos");

  async function activeWindow() {
    const { address } = await read("activewindow");
    return /^0x[0-9a-f]+$/i.test(address) ? address : null;
  }

  // An open panel must not be in a picture for the AI.
  async function panelIsGone() {
    for (let i = 0; i < 40; i++) {
      const layers = Object.values(await read("layers")).flatMap(({ levels }) =>
        Object.values(levels).flat(),
      );
      if (!layers.some(({ namespace }) => namespace.startsWith(PANEL))) return;
      await sleep(50);
    }
  }

  // The visible windows at a point, with the display of each one.
  async function windowsAt({ x, y }) {
    const [monitors, windows] = await Promise.all([
      read("monitors"),
      read("clients"),
    ]);
    const shown = monitors.flatMap((monitor) => [
      monitor.activeWorkspace?.id,
      monitor.specialWorkspace?.id,
    ]);
    return windows
      .filter(
        ({ mapped, hidden, pinned, workspace, at, size }) =>
          mapped &&
          !hidden &&
          (pinned || shown.includes(workspace.id)) &&
          x >= at[0] &&
          y >= at[1] &&
          x < at[0] + size[0] &&
          y < at[1] + size[1],
      )
      .map(({ address, monitor }) => ({
        address,
        display: monitors.find(({ id }) => id === monitor)?.name,
      }));
  }

  // Hyprland also moves the pointer to the middle of the window. After that, the pointer
  // goes to `place`, but not above a different window, because that window would get the
  // keyboard. Without a second movement, Hyprland sends a scroll to the earlier place.
  async function focus(address, place) {
    await hyprctl("dispatch", `hl.dsp.focus({ window = "address:${address}" })`);
    const there = place ? await windowsAt(place) : [];
    const allowed =
      place &&
      (!there.length || there.some((window) => window.address === address));
    const { x, y } = allowed ? place : await cursor();
    await hyprctl("dispatch", `hl.dsp.cursor.move({ x = ${x}, y = ${y} })`);
  }

  // Before a request, the window that was active before the panel gets the keyboard back.
  // A scroll also needs the pointer above a window, and not on the bar.
  async function giveBack(window, { movePointer }) {
    await panelIsGone();
    if (!window) return;
    const place = await cursor();
    const onWindow = (await windowsAt(place)).some(
      (other) => !display || other.display === display,
    );
    if (movePointer && !onWindow) return focus(window);
    if ((await activeWindow()) !== window) await focus(window, place);
  }

  // Opensky refuses to work with more than one display on Hyprland, because a picture must
  // never show a second one by accident. Thus it gets only the display with the panel. A
  // window on a different display counts as no window, so the AI cannot type there.
  function oneDisplay(exec) {
    return async (file, args, ...rest) => {
      const out = await exec(file, args, ...rest);
      const what = file === "hyprctl" && args[0] === "-j" ? args[1] : "";
      if (!display || !["monitors", "activewindow"].includes(what)) return out;
      const value = JSON.parse(out);
      if (what === "monitors")
        return JSON.stringify(value.filter(({ name }) => name === display));
      const monitor = (await read("monitors")).find(
        ({ id }) => id === value.monitor,
      );
      return monitor?.name === display ? out : "{}";
    };
  }

  return {
    use: (name) => (display = name || ""),
    activeWindow,
    cursor,
    focus,
    giveBack,
    oneDisplay,
    panelIsGone,
  };
}

module.exports = { createDesktop };
