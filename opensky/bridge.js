// Connects the panel to opensky-cli, the command-line program of Opensky.
//
// Opensky itself runs this file: ELECTRON_RUN_AS_NODE=1 opensky bridge.js
// Each line on stdout is one JSON event, in the format of "opensky-cli --json".
// The panel sends its messages over HTTP on 127.0.0.1. They need the random key from
// the first event, so no request and no API key is in a file or on a command line.
"use strict";

const { randomBytes } = require("node:crypto");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const path = require("node:path");
const { PassThrough } = require("node:stream");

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
  ...deps
}) {
  const { main } = require(path.join(app, "headless", "cli"));
  const { describe } = require(path.join(app, "headless", "approve"));
  const requests = new PassThrough();
  const signals = new EventEmitter();
  const key = randomBytes(24).toString("base64url");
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

  // opensky-cli asks before each click and before it types. Its own prompt needs a
  // terminal. Here a person answers in the panel.
  function approve(steps, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(Error("Cancelled"));
      const id = randomBytes(8).toString("hex");
      const finish = (problem) => {
        question = null;
        clearTimeout(timer);
        signal?.removeEventListener("abort", stopped);
        emit({ type: "answered", id });
        if (problem) reject(Error(problem));
        else resolve();
      };
      const stopped = () => finish("Cancelled");
      const timer = setTimeout(
        () => finish("Action cancelled. Nobody answered in time."),
        answerMs,
      );
      signal?.addEventListener("abort", stopped, { once: true });
      question = { id, finish };
      emit({ type: "question", id, steps: steps.map(describe), ms: answerMs });
    });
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
        ...deps,
      }).then(end, (error) => {
        emit({ type: "error", message: error.message });
        end(1);
      });
    },
    ask({ text }) {
      requests.write(String(text).replace(/\s*[\r\n]+\s*/g, " ") + "\n");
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
    reply(204);
    actions[message.action](message);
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
