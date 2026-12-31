"use strict";
// The contract between the plugin and Opensky. No display, no AI and no network:
//   ELECTRON_RUN_AS_NODE=1 opensky tests/bridge.test.js

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createBridge } = require("../opensky/bridge.js");

const app =
  process.env.OPENSKY_APP ||
  path.join(path.dirname(process.execPath), "resources", "app.asar", "app");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// What the simulated AI does for each request.
const plans = {
  "save it": [{ action: "click", x: 500, y: 300 }],
  "write hello": [{ action: "type", text: "hello" }],
};

async function open(
  t,
  { settings = { provider: "openrouter", apiKey: "secret-key" }, ...options } = {},
) {
  const events = [];
  const sent = []; // the steps that reach the desktop
  const models = []; // the key of each conversation
  const state = { focus: "0x1", picture: "same", ended: null };
  class Model {
    constructor(key, callbacks) {
      this.callbacks = callbacks;
      models.push(key);
    }
    async ask(text) {
      await this.callbacks.act(plans[text]);
      this.callbacks.done("Finished: " + text);
    }
    fail(message) {
      this.callbacks.error(message);
    }
    interrupt() {}
    close() {}
  }
  const bridge = createBridge({
    app,
    stdout: {
      write: (text) =>
        events.push(...text.split("\n").filter(Boolean).map((line) => JSON.parse(line))),
    },
    exit: (code) => (state.ended = code),
    patience: 200,
    providers: { openrouter: { env: "OPENROUTER_API_KEY", Client: () => Model } },
    driver: { typing: () => false },
    createScreen: () => ({
      bounds: async () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      cursor: async () => ({ x: 10, y: 10 }),
      focus: async () => state.focus,
      crop: async () => state.picture,
      frame: async () => "",
    }),
    createRunner: () => ({
      async act(steps, { signal, verify } = {}) {
        for (const step of steps) {
          await verify?.(step, step.action);
          signal?.throwIfAborted();
          sent.push(step.action + (step.text ? " " + step.text : ""));
        }
        return "Done";
      },
    }),
    ...options,
  });
  t.after(() => bridge.end(0));

  let read = 0;
  async function next(type) {
    for (const end = Date.now() + 3000; Date.now() < end; await sleep(5))
      while (read < events.length) {
        const event = events[read++];
        if (event.type === type) return event;
      }
    throw Error(`No event "${type}" in ${JSON.stringify(events)}`);
  }
  const ready = await next("ready");
  const send = async (message, key = ready.key) => {
    const response = await fetch(ready.address, {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: JSON.stringify(message),
    });
    return response.status;
  };
  await send({ action: "start", ...settings });
  const ask = (text) => send({ action: "ask", text });
  const answer = ({ id }, allow) => send({ action: "answer", id, allow });
  return { events, sent, models, state, next, send, ask, answer };
}

test("a click waits for a person, and Allow sends it", async (t) => {
  const { sent, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  assert.deepEqual(question.steps, ["click at 50% across, 30% down"]);
  assert.deepEqual(sent, []);
  await answer(question, true);
  assert.equal((await next("done")).text, "Finished: save it");
  assert.deepEqual(sent, ["click"]);
});

test("Refuse sends nothing", async (t) => {
  const { sent, next, ask, answer } = await open(t);
  await ask("save it");
  await answer(await next("question"), false);
  assert.match((await next("error")).message, /cancelled/i);
  assert.deepEqual(sent, []);
});

test("no answer means no", async (t) => {
  const { sent, next, ask } = await open(t, { answerMs: 50 });
  await ask("save it");
  assert.match((await next("error")).message, /Nobody answered/);
  assert.deepEqual(sent, []);
});

test("Stop closes a question, and a late Allow has no effect", async (t) => {
  const { sent, next, send, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  await send({ action: "stop" });
  assert.match((await next("error")).message, /cancelled/i);
  await answer(question, true);
  await sleep(100);
  assert.deepEqual(sent, []);
});

test("after Allow, it types into the active window", async (t) => {
  const { sent, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  assert.deepEqual(question.steps, ['type "hello"']);
  await answer(question, true);
  await next("done");
  assert.deepEqual(sent, ["type hello"]);
});

test("it types nothing if a different window is active", async (t) => {
  const { sent, state, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  state.focus = "0x2";
  await answer(question, true);
  assert.match((await next("error")).message, /changed/);
  assert.deepEqual(sent, []);
});

test("it does not click if the target looks different", async (t) => {
  const { sent, state, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  state.picture = "different";
  await answer(question, true);
  assert.match((await next("error")).message, /changed/);
  assert.deepEqual(sent, []);
});

test("a built-in command needs no AI and no answer", async (t) => {
  const { events, sent, next, ask } = await open(t, { settings: {}, providers: undefined });
  await ask("scroll down");
  await next("done");
  assert.deepEqual(sent, ["scroll"]);
  assert.ok(!events.some((event) => event.type === "question"));
});

test("without an AI, a different request gives an error", async (t) => {
  const { sent, next, ask } = await open(t, { settings: {}, providers: undefined });
  await ask("save it");
  assert.match((await next("error")).message, /provider/i);
  assert.deepEqual(sent, []);
});

test("a second request continues the conversation", async (t) => {
  const { sent, models, next, ask, answer } = await open(t);
  for (const text of ["save it", "write hello"]) {
    await ask(text);
    await answer(await next("question"), true);
    await next("done");
  }
  assert.deepEqual(sent, ["click", "type hello"]);
  assert.equal(models.length, 1);
});

test("a message without the key has no effect", async (t) => {
  const { sent, send, state } = await open(t);
  assert.equal(await send({ action: "quit" }, "wrong"), 403);
  assert.equal(state.ended, null);
  assert.deepEqual(sent, []);
});

test("other programs do not get the API key", async (t) => {
  const { models, next, ask, answer } = await open(t);
  await ask("save it");
  await answer(await next("question"), true);
  await next("done");
  assert.deepEqual(models, ["secret-key"]);
  assert.ok(!Object.values(process.env).includes("secret-key"));
});

test("the program ends when nobody uses it", async (t) => {
  const { state } = await open(t, { idleMs: 60 });
  await sleep(200);
  assert.equal(state.ended, 0);
});
