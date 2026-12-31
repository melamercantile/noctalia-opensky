// Corrects three faults of opensky-cli (seen in 0.9.17 to 0.9.22) on Hyprland. The corrections
// also fit a version without the faults. When Opensky does the same, delete
// this file, and the lines with `createRunner` and `corrected` in bridge.js.
"use strict";

// One step of a mouse wheel is 100 for Opensky, and 15 in Wayland.
const STEP = 100;
const WAYLAND_STEP = 15;

// `run` starts a program.
function corrected(createRunner, run) {
  return ({ driver, ...options }) => {
    // Opensky gives the number of steps as the distance, so a window nearly does not move.
    // Each step goes alone, because Chromium continues to move after one large distance.
    async function scroll(dy) {
      const distance = String(Math.sign(dy) * WAYLAND_STEP);
      for (let left = Math.abs(dy); left > 0; left -= STEP)
        await run("wlrctl", ["pointer", "scroll", distance, "0"]);
    }

    // Opensky types each letter with its own wtype, and Stop ends the one that runs. In the
    // middle of a key, the window then repeats this key again and again. Without the signal,
    // wtype finishes its letter, and Stop has its effect before the next one.
    const type = (letter, signal, target, check) =>
      driver.type(letter, undefined, target, async () => {
        await check?.();
        signal?.throwIfAborted();
      });

    const runner = createRunner({ ...options, driver: { ...driver, scroll, type } });

    // Before a click, Opensky compares the target with its picture from before the
    // question. It does that when the pointer is already there. But then many buttons have a
    // different colour, and without a hardware cursor, the pointer itself is in the picture.
    // So the click fails. This function compares the target directly before the pointer goes
    // there. The window of Opensky does the same.
    function act(steps, { verify, ...rest } = {}) {
      const compared = new Set();
      const check = (step, method) => {
        if (compared.has(step)) method = "move"; // compares only the display
        else if (method === "move") {
          compared.add(step);
          method = step.action.includes("click") ? "click" : step.action;
        }
        return verify(step, method);
      };
      return runner.act(steps, { ...rest, verify: verify && check });
    }
    return { act };
  };
}

module.exports = { corrected };
