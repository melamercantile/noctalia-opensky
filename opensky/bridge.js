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
const { createDesktop } = require("./hyprland.js");

// The time limit of Opensky for a question. No answer means no.
const ANSWER_MS = 24_000;
// The program ends after this time without a message or an event.
const IDLE_MS = 10 * 60_000;

// The environment variables that opensky-cli reads.
const KEY_NAMES = {
  openrouter: "OPENROUTER_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  custom: "OPENSKY_CUSTOM_API_KEY",
};

function createBridge({
  app,
  stdout = process.stdout,
  exit = process.exit,
  answerMs = ANSWER_MS,
  idleMs = IDLE_MS,
  pictures = process.env.XDG_RUNTIME_DIR,
  hyprctl,
  exec,
  ...deps
}) {
  const opensky = (...file) => require(path.join(app, ...file));
  const { main } = opensky("headless", "cli");
  const { describe } = opensky("headless", "approve");
  const { createScreen, run } = opensky("headless", "capture");
  const { LocalCommands } = opensky("commands");

  const desktop = createDesktop({ hyprctl });
  const requests = new PassThrough();
  const signals = new EventEmitter();
  const key = randomBytes(24).toString("base64url");
  let screen;
  let before = null; // the active window when the panel opened
  let question = null;
  let started = false;
  let idle = null;

  function stayOpen() {
    clearTimeout(idle);
    idle = setTimeout(() => end(0), idleMs);
  }
  const output = {
    write(text) {
      stayOpen();
      return stdout.write(text);
    },
  };
  const emit = (event) => output.write(JSON.stringify(event) + "\n");

  // "Click" and "double click" mean the place of the pointer, so it must not move before
  // them. If a later version of Opensky cannot tell this, the pointer never moves.
  function isClick(text) {
    try {
      return /click/.test(new LocalCommands().peek(text)?.action ?? "");
    } catch {
      return true;
    }
  }

  // The place of the first click. It is always in the middle of the picture.
  async function picture(steps, id) {
    const step = steps.find(
      ({ action, x }) => x != null && action.includes("click"),
    );
    if (!step || !pictures) return "";
    const { width, height } = await screen.bounds();
    const w = 2 * Math.min(step.x, 1000 - step.x, (200 * 1000) / width);
    const h = 2 * Math.min(step.y, 1000 - step.y, (80 * 1000) / height);
    const image = await screen.crop({
      x: step.x - w / 2,
      y: step.y - h / 2,
      w,
      h,
    });
    const file = path.join(pictures, `noctalia-opensky-${id}.png`);
    fs.writeFileSync(file, Buffer.from(image.split(",")[1], "base64"), {
      mode: 0o600,
    });
    return file;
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
  // terminal. Here a person answers in the panel.
  async function approve(steps, signal) {
    const id = randomBytes(8).toString("hex");
    const window = await desktop.activeWindow();
    const place = await desktop.cursor();
    const image = await picture(steps, id).catch(() => "");
    const problem = await answerTo(
      { id, steps: steps.map(describe), picture: image },
      signal,
    );
    if (image) fs.rmSync(image, { force: true });

    // After Allow, the desktop must be as it was before the question. If the window is
    // active before the panel closes, it stays active. In all other cases, the person
    // possibly uses a different window now, and that one keeps the keyboard.
    const active = problem ? await desktop.activeWindow() : window;
    const point = problem ? await desktop.cursor() : place;
    if (active && !problem) await desktop.focus(active, point);
    emit({ type: "answered", id });
    await desktop.panelIsGone();
    if (active && (await desktop.activeWindow()) !== active)
      await desktop.focus(active, point);
    if (problem) throw Error(problem);
  }

  const actions = {
    start({ provider, model, apiKey, address }) {
      if (started) return;
      started = true;
      const argv = ["--json"];
      if (provider) argv.push("--provider", provider);
      if (model) argv.push("--model", model);
      // A copy, so that the programs that Opensky opens do not get the key.
      const env = { ...process.env };
      if (apiKey && KEY_NAMES[provider]) env[KEY_NAMES[provider]] = apiKey;
      if (provider === "custom") env.OPENSKY_CUSTOM_BASE_URL = address;
      main({
        argv,
        env,
        stdin: requests,
        stdout: output,
        // With --json, only a failed start writes here.
        stderr: {
          write: (text) => emit({ type: "error", message: text.trim() }),
        },
        signals,
        approve,
        // The answer comes from the panel. Thus the typed text cannot go into
        // the terminal that asked, because there is no terminal.
        remote: async () => true,
        createScreen: () =>
          (screen = createScreen({ exec: desktop.oneDisplay(exec ?? run) })),
        ...deps,
      }).then(end, (error) => {
        emit({ type: "error", message: error.message });
        end(1);
      });
    },
    // The panel opened on this display.
    async open({ display }) {
      desktop.use(display);
      before = await desktop.activeWindow();
    },
    async ask({ text }) {
      const request = String(text).replace(/\s*[\r\n]+\s*/g, " ");
      await desktop.giveBack(before, { movePointer: !isClick(request) });
      requests.write(request + "\n");
    },
    answer({ id, allow }) {
      if (question?.id === id)
        question.finish(allow === true ? null : "Action cancelled");
    },
    stop() {
      signals.emit("SIGINT");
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
    stayOpen();
    try {
      await actions[message.action](message);
      reply(204);
    } catch (error) {
      emit({ type: "error", message: error.message });
      reply(500);
    }
  });

  function end(code) {
    clearTimeout(idle);
    server.close();
    server.closeAllConnections();
    exit(code);
  }

  server.listen(0, "127.0.0.1", () =>
    emit({
      type: "ready",
      address: `http://127.0.0.1:${server.address().port}/`,
      key,
    }),
  );
  return { end };
}

if (require.main === module) {
  // An Electron program that Opensky opens would start as Node.js with this variable.
  delete process.env.ELECTRON_RUN_AS_NODE;
  const app = path.join(
    path.dirname(process.execPath),
    "resources",
    "app.asar",
    "app",
  );
  // The same preparation as in bin/opensky-cli.js of Opensky.
  require("node:net").setDefaultAutoSelectFamilyAttemptTimeout(1000);
  require(path.join(app, "certificates")).trustSystem();
  createBridge({ app });
}

module.exports = { createBridge };
