// Connects the panel to opensky-cli, the command-line program of Opensky.
//
// Opensky itself runs this file: ELECTRON_RUN_AS_NODE=1 opensky bridge.js
// Each line on stdout is one JSON event, in the format of "opensky-cli --json".
// The panel sends its messages over HTTP on 127.0.0.1. They need the random key from
// the first event, so no request and no API key is in a file or on a command line.
"use strict";

const { randomBytes } = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { anyPicture, corrected } = require("./corrections.js");
const { createExtras } = require("./extras.js");
const { createDesktop } = require("./hyprland.js");
const { pictureOf } = require("./picture.js");
const { createVoice } = require("./voice.js");

// The time limit of Opensky for a question. No answer means no.
const ANSWER_MS = 24_000;
// The program ends after this time without a message or an event.
const IDLE_MS = 10 * 60_000;
// Noctalia loses a line above 64 KiB, so the texts must be shorter.
const TEXT_LIMIT = 10_000;

// The environment variables that opensky-cli reads.
const KEY_NAMES = {
  openrouter: "OPENROUTER_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  custom: "OPENSKY_CUSTOM_API_KEY",
};
const NEEDS_KEY = ["openrouter", "vercel"];
// If the person chose no AI, opensky-cli takes the first one of these that is set.
const DETECTED = ["OPENROUTER_API_KEY", "AI_GATEWAY_API_KEY", "OPENSKY_CUSTOM_BASE_URL"];

function createBridge({
  app,
  stdout = process.stdout,
  exit = process.exit,
  folder = process.env.XDG_RUNTIME_DIR,
  answerMs = ANSWER_MS,
  idleMs = IDLE_MS,
  panelMs,
  hyprctl,
  exec,
  speech, // the folder of the speech program
  microphone,
  extras: extraOptions,
  providers,
  ...deps
}) {
  const opensky = (...file) => require(path.join(app, ...file));
  const cli = opensky("headless", "cli");
  const { describe } = opensky("headless", "approve");
  const { createScreen, run } = opensky("headless", "capture");
  const { createRunner } = opensky("headless", "runner");
  const { LocalCommands, validate } = opensky("commands");

  const desktop = createDesktop({ hyprctl, panelMs });
  exec ??= run;
  const see = desktop.oneDisplay(exec);
  const requests = new PassThrough();
  const signals = new EventEmitter();
  const key = randomBytes(24).toString("base64url");
  let screen;
  let voice = null;
  let finishSpeech = null; // a function while Opensky listens
  let askFirst = true;
  let request = new AbortController(); // for the steps in extras.js
  let result = {}; // what a command of the person gave: a screenshot or a recording
  let stopRequest = null; // a function while a request runs
  let question = null; // the open question
  let started = false;
  let missing = null; // what the AI needs: "provider" or "key"
  let hyprland = true;
  let idle = null;

  function emit(event) {
    clearTimeout(idle);
    idle = setTimeout(() => end(0), idleMs).unref();
    stdout.write(JSON.stringify(event) + "\n");
  }
  function fail(error) {
    stopRequest = null;
    emit({ type: "error", message: error.message, code: error.problem });
  }
  const extras = createExtras({
    screen: () => screen,
    display: desktop.displayName,
    panelIsGone: desktop.panelIsGone,
    emit,
    ...extraOptions,
  });
  // Each line from opensky-cli is one event.
  const output = {
    write(line) {
      const event = JSON.parse(line);
      if (event.type === "done" || event.type === "error") stopRequest = null;
      // The panel has its own text for a code. This one names environment variables.
      if (event.type === "error" && /^No provider configured/.test(event.message))
        event.code = missing;
      if (event.type === "done") Object.assign(event, result);
      if (event.text?.length > TEXT_LIMIT)
        event.text = event.text.slice(0, TEXT_LIMIT) + "…";
      emit(event);
    },
  };

  // The action of a built-in command, for example "scroll". If a later version of Opensky
  // cannot tell it, the request counts as a click, so that the pointer does not move.
  function builtIn(text) {
    try {
      return new LocalCommands().peek(text)?.action ?? "";
    } catch {
      return "click";
    }
  }

  // Resolves to the reason why the steps must not run, or to null.
  function answerTo(event, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve("Cancelled");
      const finish = (problem) => {
        question = null;
        clearTimeout(timer);
        signal?.removeEventListener("abort", stopped);
        resolve(problem);
      };
      const stopped = () => finish("Cancelled");
      const timer = setTimeout(
        finish,
        answerMs,
        "Action cancelled. Nobody answered in time.",
      );
      signal?.addEventListener("abort", stopped, { once: true });
      question = { id: event.id, finish };
      emit({ type: "question", ...event, ms: answerMs });
    });
  }

  // opensky-cli asks before each click and before it types. Its own prompt needs a
  // terminal. Here a person answers in the panel, and sees a picture of each click.
  async function approve(steps, signal) {
    if (!askFirst) return;
    const shown = steps.map((step) => ({
      text: describe(step) + (step.action === "record" ? ` the screen for ${step.seconds} s` : ""),
    }));
    if (JSON.stringify(shown).length > TEXT_LIMIT)
      throw Error("The text is too long for the panel. Nothing was sent.");
    const id = randomBytes(8).toString("hex");
    const window = await desktop.activeWindow();
    const place = await desktop.cursor();
    const display = await screen.bounds();
    try {
      for (const [index, step] of steps.entries()) {
        if (step.x == null || !step.action.includes("click")) continue;
        const target = {
          x: Math.round(display.x + (step.x * display.width) / 1000),
          y: Math.round(display.y + (step.y * display.height) / 1000),
        };
        const image = await pictureOf(target, display, see, signal);
        const file = path.join(folder, `noctalia-opensky-${id}-${index}.png`);
        shown[index].picture = file;
        fs.writeFileSync(file, image, { mode: 0o600 });
      }
      const problem = await answerTo({ id, steps: shown }, signal);

      // After Allow, the desktop must be as it was before the question. If the window is
      // active before the panel closes, it stays active. In all other cases, the person
      // possibly uses a different window now, and that one keeps the keyboard.
      let [keep, point] = [window, place];
      try {
        if (problem)
          [keep, point] = [await desktop.activeWindow(), await desktop.cursor()];
        else if (window) await desktop.focus(window, place);
        else await desktop.movePointer(place);
      } finally {
        emit({ type: "answered", id });
      }
      await desktop.panelIsGone();
      if (keep && (await desktop.activeWindow())?.address !== keep.address)
        await desktop.focus(keep, point);
      if (problem) throw Error(problem);
    } finally {
      for (const { picture } of shown)
        if (picture) fs.rmSync(picture, { force: true });
    }
  }

  const actions = {
    start({ provider, model, apiKey, address, instructions, language, slow, ask = true }) {
      if (started) return;
      started = true;
      askFirst = ask;
      voice = createVoice({
        server: speech && new (opensky("whisper").WhisperServer)(speech),
        language,
        open: microphone,
      });
      // Opensky can control only Hyprland and X11, and stops at once on a different compositor.
      hyprland = Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE);
      if (!hyprland) return;
      const argv = slow ? ["--json", "--slow"] : ["--json"];
      // A copy, so that the programs that Opensky opens do not get the key.
      const env = { ...process.env };
      if (apiKey && KEY_NAMES[provider]) env[KEY_NAMES[provider]] = apiKey;
      if (provider === "custom") env.OPENSKY_CUSTOM_BASE_URL = address;
      if (!provider) missing = "provider";
      else if (NEEDS_KEY.includes(provider) && !env[KEY_NAMES[provider]]) missing = "key";
      // Without an AI, the built-in commands work, and no AI gets a picture.
      if (missing) for (const name of DETECTED) delete env[name];
      else {
        argv.push("--provider", provider);
        if (model) argv.push("--model", model);
      }
      const createCorrected = corrected(createRunner, exec);
      cli.main({
        argv,
        env,
        stdin: requests,
        stdout: output,
        // With --json, only a failed start writes here.
        stderr: { write: (text) => fail(Error(text.trim())) },
        signals,
        approve,
        // opensky-cli refuses to type if the text can go into the terminal that asked.
        // This program has no terminal, because the person answers in the panel.
        remote: async () => true,
        createScreen: () => (screen = anyPicture(createScreen, see)),
        createRunner: extras.withCommands(createCorrected, (made) => (result = made)),
        providers: extras.withClients(providers ?? cli.providers, {
          instructions: String(instructions ?? "").slice(0, 3000),
          validate,
          approve,
          request: () => request.signal,
        }),
        ...deps,
      })
        .catch(fail)
        .then(end);
    },
    // The reply comes while the panel is still open, because a different window can become
    // the last used one when the panel closes.
    async ask({ text, heard = false }) {
      if (!hyprland)
        return emit({ type: "error", code: "hyprland", message: "Hyprland does not run." });
      if (stopRequest)
        return emit({ type: "error", message: "Opensky still works." });
      const controller = new AbortController();
      const { signal } = controller;
      stopRequest = () => controller.abort();
      const line = String(text).replace(/\s*[\r\n]+\s*/g, " ");
      result = {};
      await desktop.selectDisplay();
      const window = await desktop.lastWindow();
      desktop
        .prepare(window, builtIn(line), signal)
        .then(() => {
          if (signal.aborted) throw Error("Cancelled");
          request = new AbortController();
          stopRequest = () => {
            request.abort();
            signals.emit("SIGINT");
          };
          requests.write(line + "\n");
        })
        .catch(fail);
      // Now the panel can close.
      if (heard) emit({ type: "heard", text: line });
    },
    // The reply comes immediately. The request starts when the person stops to speak.
    listen() {
      if (!hyprland) return actions.ask({});
      if (stopRequest) return finishSpeech?.();
      const controller = new AbortController();
      stopRequest = () => controller.abort();
      const finished = new Promise((resolve) => (finishSpeech = resolve));
      emit({ type: "mode", mode: "listening" });
      voice
        .listen({ signal: controller.signal, finished })
        .then((text) => {
          controller.signal.throwIfAborted();
          stopRequest = null;
          return actions.ask({ text, heard: true });
        })
        .catch(fail)
        .finally(() => (finishSpeech = null));
    },
    answer({ id, allow }) {
      if (question?.id === id)
        question.finish(allow === true ? null : "Action cancelled");
    },
    stop() {
      stopRequest?.();
    },
    quit() {
      end(0);
    },
  };

  const server = http.createServer(async (request, response) => {
    const reply = (status) => response.writeHead(status).end();
    if (
      request.method !== "POST" ||
      request.headers.authorization !== "Bearer " + key
    )
      return reply(403);
    let body = "";
    for await (const part of request) {
      body += part;
      if (body.length > 100_000) return reply(413);
    }
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return reply(400);
    }
    if (!Object.hasOwn(actions, message?.action)) return reply(400);
    try {
      await actions[message.action](message);
    } catch (error) {
      fail(error);
    }
    reply(204);
  });

  // The short wait is for the reply to the last message.
  function end(code) {
    clearTimeout(idle);
    voice?.close();
    setTimeout(() => {
      server.close();
      server.closeAllConnections();
      exit(code);
    }, 50);
  }

  server.listen(0, "127.0.0.1", () => {
    // An AppImage can write text without a line end before the first event.
    stdout.write("\n");
    emit({
      type: "ready",
      address: `http://127.0.0.1:${server.address().port}/`,
      key,
    });
  });
  return { end };
}

if (require.main === module) {
  // An Electron program that Opensky opens would start as Node.js with this variable.
  delete process.env.ELECTRON_RUN_AS_NODE;
  // The code of Opensky is next to its program. The packages of Arch Linux use the
  // Electron of the system, and have the code in /usr/lib/opensky.
  const folder = [
    path.join(path.dirname(process.execPath), "resources"),
    "/usr/lib/opensky/resources",
    "/usr/lib/opensky",
  ].find((name) => fs.existsSync(path.join(name, "app.asar")));
  const app = path.join(folder, "app.asar", "app");
  // The same preparation as in bin/opensky-cli.js of Opensky.
  require("node:net").setDefaultAutoSelectFamilyAttemptTimeout(1000);
  require(path.join(app, "certificates")).trustSystem();
  createBridge({ app, speech: path.join(folder, "whisper") });
  // Without Noctalia, nobody can answer or stop a request. An empty line has no effect in
  // Noctalia, but it fails as soon as Noctalia is gone.
  process.stdout.on("error", () => process.exit());
  setInterval(() => process.stdout.write("\n"), 3000).unref();
}

module.exports = { createBridge };
