// Corrects five faults of opensky-cli (seen in 0.9.17 to 0.9.22) on Hyprland. The corrections
// also fit a version without the faults. When Opensky does the same, delete
// this file, and the lines with `createRunner` and `corrected` in bridge.js.
"use strict";

const { setTimeout: sleep } = require("node:timers/promises");

// One step of a mouse wheel is 100 for Opensky, and 15 in Wayland.
const STEP = 100;
const WAYLAND_STEP = 15;

// The cursor of a text field blinks, and is back in the picture within this time.
const BLINK_MS = 1200;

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
      const check = async (step, method) => {
        if (compared.has(step)) method = "move"; // compares only the display
        else if (method === "move") {
          compared.add(step);
          method = step.action.includes("click") ? "click" : step.action;
        }
        // Opensky compares one picture, and stops if a cursor in it blinks. Here the target must
        // also be the same as before, but the comparison can wait for that.
        for (const end = Date.now() + BLINK_MS; ; await sleep(50))
          try {
            return await verify(step, method);
          } catch (error) {
            const picture = method === "click" || method === "scroll";
            if (!picture || rest.signal?.aborted || Date.now() > end) throw error;
          }
      };
      return runner.act(steps, { ...rest, verify: verify && check });
    }
    return { act };
  };
}

// Opensky asks grim for a JPEG picture, but the grim of Debian and Ubuntu cannot make one. Then
// the AI gets a PNG picture.
function anyPicture(createScreen, run) {
  async function exec(file, args, signal) {
    const at = file === "grim" ? args.indexOf("jpeg") : -1;
    if (at < 0) return run(file, args, signal);
    try {
      return await run(file, args, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      const quality = args.indexOf("-q");
      const png = args.with(at, "png");
      if (quality >= 0) png.splice(quality, 2);
      return run(file, png, signal);
    }
  }
  const screen = createScreen({ exec });
  // The first bytes of each PNG file are iVBOR in base64.
  const frame = async (signal) =>
    (await screen.frame(signal)).replace(/^data:image\/jpeg;base64,(?=iVBOR)/, "data:image/png;base64,");
  return { ...screen, frame };
}

module.exports = { anyPicture, corrected };
