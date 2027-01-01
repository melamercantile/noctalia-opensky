// Functions of the Opensky window that opensky-cli does not have: screenshots, recordings and
// the instructions of the person. They use only the public parameters of opensky-cli. If a later
// version of opensky-cli has one of them, remove it here.
"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const isExtra = ({ action }) => action === "copy_region" || action === "record";

// Runs a program until it ends. `input` goes to its stdin. After `seconds`, or if the signal
// aborts, the program gets SIGINT, so that it can complete its file.
function start(file, args, { input, seconds, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["pipe", "ignore", "ignore"] });
    const interrupt = () => child.kill("SIGINT");
    const timer = seconds && setTimeout(interrupt, seconds * 1000);
    signal?.addEventListener("abort", interrupt, { once: true });
    const finish = (problem) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", interrupt);
      if (signal?.aborted) reject(Error("Cancelled"));
      else if (problem) reject(Error(problem));
      else resolve();
    };
    child.once("error", () => finish(`Install ${file} for this function.`));
    child.once("exit", (code) => finish(code && !seconds ? `${file} failed.` : null));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// The folder for videos in the language of the person.
function videos(home = os.homedir()) {
  try {
    const file = path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "user-dirs.dirs");
    const [, folder] = /^XDG_VIDEOS_DIR="(.+)"$/m.exec(fs.readFileSync(file, "utf8"));
    return folder.replace("$HOME", home);
  } catch {
    return path.join(home, "Videos");
  }
}

// `screen` and `display` are functions, because both can change with each request.
function createExtras({ screen, display, panelIsGone, emit, run = start, folder = videos }) {
  // Returns the text for the AI, and the event for the person.
  async function perform(step, signal) {
    if (step.action === "copy_region") {
      const image = (await screen().crop(step, signal)).split(",")[1];
      await run("wl-copy", ["--type", "image/png"], { input: Buffer.from(image, "base64"), signal });
      return { text: "Screenshot copied", code: "screenshot" };
    }
    await panelIsGone(signal);
    fs.mkdirSync(folder(), { recursive: true });
    const file = path.join(folder(), `Opensky-${Date.now()}.webm`);
    emit({ type: "mode", mode: "recording" });
    try {
      // -D: also the pictures in which nothing changes. VP8 is in the FFmpeg of each system.
      const format = ["-c", "libvpx", "-x", "yuv420p", "-D", "-r", "30"];
      await run("wf-recorder", ["-o", display(), ...format, "-f", file], { seconds: step.seconds, signal });
      if (!fs.statSync(file, { throwIfNoEntry: false })?.size)
        throw Error("wf-recorder made no recording.");
    } catch (error) {
      fs.rmSync(file, { force: true });
      throw error;
    } finally {
      emit({ type: "mode", mode: "working" });
    }
    return { text: "Saved " + path.basename(file), code: "recording", file };
  }

  // For a command of the person, for example "screenshot" or "record 5". Opensky gives it alone.
  const withCommands = (createRunner, done) => (options) => {
    const runner = createRunner(options);
    async function act(steps, rest = {}) {
      if (!isExtra(steps[0])) return runner.act(steps, rest);
      const { text, ...result } = await perform(steps[0], rest.signal);
      done(result);
      return text;
    }
    return { act };
  };

  // For the AI. `request` gives the signal of the present request.
  function withClients(providers, { instructions, validate, approve, request }) {
    const extended = (Client) =>
      class extends Client {
        constructor(key, callbacks) {
          const preferences = [callbacks.preferences, instructions].filter(Boolean).join("\n");
          super(key, { ...callbacks, preferences, act });

          async function act(steps, local) {
            if (local || !steps.some(isExtra)) return callbacks.act(steps, local);
            validate(steps);
            const signal = request();
            const results = [];
            for (let rest = steps; rest.length; ) {
              const next = rest.findIndex(isExtra);
              const before = next < 0 ? rest : rest.slice(0, next);
              // Opensky watches the mouse until a step runs, also while a recording runs.
              results.push(await callbacks.act(before.length ? before : [{ action: "wait" }]));
              if (next < 0) break;
              if (rest[next].action === "record") await approve([rest[next]], signal);
              results.push((await perform(rest[next], signal)).text);
              rest = rest.slice(next + 1);
            }
            return results.filter(Boolean).join(". ");
          }
        }
      };
    return Object.fromEntries(
      Object.entries(providers).map(([id, provider]) => [
        id,
        { ...provider, Client: () => extended(provider.Client()) },
      ]),
    );
  }

  return { withClients, withCommands };
}

module.exports = { createExtras, videos };
