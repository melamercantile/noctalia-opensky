// Corrects two faults of opensky-cli (seen in 0.9.17 to 0.9.22) on Hyprland. Both corrections
// also fit a version without the fault. When Opensky does the same, delete this file.
"use strict";

// One step of a mouse wheel is 15 in Wayland. For Opensky, it is 100.
const WHEEL_STEP = 15 / 100;

// `run` starts a program.
function corrected(createRunner, run) {
  return ({ driver, ...options }) => {
    // Opensky gives the number of steps as the distance, so a window nearly does not move.
    const scroll = (dy) =>
      run("wlrctl", ["pointer", "scroll", String(Math.round(dy * WHEEL_STEP)), "0"]);
    const runner = createRunner({ ...options, driver: { ...driver, scroll } });

    // Before a click, Opensky compares the target with its picture from before the
    // question. It does that when the pointer is already there, but many buttons have a
    // different colour then, and the click fails. So this function compares the target
    // directly before the pointer goes there. The window of Opensky does the same.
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
