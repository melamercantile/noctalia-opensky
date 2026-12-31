"use strict";
// The contract between the plugin and Opensky. No display, no AI and no network:
//   ELECTRON_RUN_AS_NODE=1 opensky tests/bridge.test.js

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createBridge } = require("../opensky/bridge.js");

const app =
  process.env.OPENSKY_APP ||
  path.join(path.dirname(process.execPath), "resources", "app.asar", "app");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// With this variable, Opensky uses its part for Hyprland.
process.env.HYPRLAND_INSTANCE_SIGNATURE = "test";

// Two displays, each with a bar of 40 pixels. The panel is on DP-2, above the window 0xc.
function simulatedHyprland() {
  const monitor = (id, name, workspace) => ({
    id,
    name,
    x: 1920 * id,
    y: 0,
    width: 1920,
    height: 1080,
    scale: 1,
    transform: 0,
    activeWorkspace: { id: workspace },
    specialWorkspace: { id: 0 },
  });
  const window = (address, monitor, workspace, x, width) => ({
    address,
    monitor,
    workspace: { id: workspace },
    at: [x, 40],
    size: [width, 1040],
    pid: 10,
    mapped: true,
    hidden: false,
    pinned: false,
  });
  const monitors = [monitor(0, "DP-1", 1), monitor(1, "DP-2", 6)];
  const windows = [
    window("0xa", 0, 1, 0, 1920),
    window("0xb", 1, 6, 2520, 1320),
    window("0xc", 1, 6, 1920, 600),
  ];
  const desktop = {
    active: "0xb",
    pointer: { x: 2000, y: 10 }, // on the bar of DP-2
    panel: true,
    works: true, // Hyprland does what the bridge asks
    picture: "same",
    captures: [], // the arguments of each screenshot
  };
  // With follow_mouse = 1, the window below the pointer gets the keyboard.
  function move(x, y) {
    desktop.pointer = { x, y };
    const below = windows.find(
      ({ at, size }) =>
        x >= at[0] && y >= at[1] && x < at[0] + size[0] && y < at[1] + size[1],
    );
    if (below) desktop.active = below.address;
  }
  desktop.closePanel = () => {
    desktop.panel = false;
    move(desktop.pointer.x, desktop.pointer.y);
  };
  desktop.hyprctl = async (command, text) => {
    if (command === "dispatch") {
      const address = /address:(0x[0-9a-f]+)/.exec(text)?.[1];
      const point = /x = (-?\d+), y = (-?\d+)/.exec(text);
      if (address && desktop.works) {
        const { at, size } = windows.find((w) => w.address === address);
        move(at[0] + size[0] / 2, at[1] + size[1] / 2);
      } else if (point && desktop.works) move(Number(point[1]), Number(point[2]));
      return "ok";
    }
    const panel = [{ namespace: "noctalia-attached-panel" }];
    const answers = {
      monitors,
      clients: windows,
      cursorpos: desktop.pointer,
      activewindow: windows.find((w) => w.address === desktop.active) ?? {},
      layers: {
        "DP-1": { levels: { 2: [] } },
        "DP-2": { levels: { 2: desktop.panel ? panel : [] } },
      },
    };
    return JSON.stringify(answers[text]);
  };
  desktop.exec = async (file, args) => {
    if (file === "hyprctl") return desktop.hyprctl(...args);
    desktop.captures.push([file, ...args].join(" "));
    return Buffer.from(desktop.picture);
  };
  return desktop;
}

// What the simulated AI does for each request.
const plans = {
  "save it": [{ action: "click", x: 500, y: 300 }],
  "write hello": [{ action: "type", text: "hello" }],
};

async function open(
  t,
  { settings = { provider: "openrouter", apiKey: "secret-key" }, ...options } = {},
) {
  const desktop = simulatedHyprland();
  const pictures = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-"));
  const events = [];
  const sent = []; // the steps that reach the desktop
  const places = []; // the pointer and the active window at each of them
  const models = []; // the key of each conversation
  const state = { ended: null };
  class Model {
    constructor(key, callbacks) {
      this.callbacks = callbacks;
      models.push(key);
    }
    async ask(text) {
      if (text === "look") await this.callbacks.frame();
      else await this.callbacks.act(plans[text]);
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
    pictures,
    hyprctl: desktop.hyprctl,
    exec: desktop.exec,
    stdout: {
      write(text) {
        for (const line of text.split("\n").filter(Boolean)) {
          const event = JSON.parse(line);
          events.push(event);
          // The panel opens, and the person moves the pointer to a button.
          if (event.type === "question")
            Object.assign(desktop, { panel: true, pointer: { x: 2050, y: 200 } });
          if (event.type === "answered") desktop.closePanel();
        }
        return true;
      },
    },
    exit: (code) => (state.ended = code),
    patience: 200,
    providers: { openrouter: { env: "OPENROUTER_API_KEY", Client: () => Model } },
    driver: { typing: () => false },
    createRunner: () => ({
      async act(steps, { signal, verify } = {}) {
        for (const step of steps) {
          await verify?.(step, step.action);
          signal?.throwIfAborted();
          sent.push(step.action + (step.text ? " " + step.text : ""));
          places.push({ ...desktop.pointer, window: desktop.active });
        }
        return "Done";
      },
    }),
    ...options,
  });
  t.after(() => {
    bridge.end(0);
    fs.rmSync(pictures, { recursive: true });
  });

  let read = 0;
  async function next(type) {
    for (const end = Date.now() + 4000; Date.now() < end; await sleep(5))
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
  await send({ action: "open", display: "DP-2" });
  const ask = (text) => {
    desktop.closePanel();
    return send({ action: "ask", text });
  };
  const answer = ({ id }, allow) => send({ action: "answer", id, allow });
  return { desktop, events, sent, places, models, state, next, send, ask, answer };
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
  await sleep(150);
  assert.deepEqual(sent, []);
});

test("the question shows the place of the click", async (t) => {
  const { desktop, next, ask, answer } = await open(t);
  await ask("save it");
  const { id, picture } = await next("question");
  assert.equal(fs.readFileSync(picture, "utf8"), "same");
  assert.equal(fs.statSync(picture).mode & 0o777, 0o600);
  // 400 x 160 pixels, with the target (1920 + 960, 324) in the middle
  assert.ok(desktop.captures.some((c) => c.includes("-g 2680,244 400x160")));
  await answer({ id }, true);
  await next("done");
  assert.ok(!fs.existsSync(picture));
});

test("after Allow, it types into the window that was active before", async (t) => {
  const { sent, places, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  assert.deepEqual(question.steps, ['type "hello"']);
  await answer(question, true);
  await next("done");
  assert.deepEqual(sent, ["type hello"]);
  assert.equal(places[0].window, "0xb");
});

test("it types nothing if that window does not become active again", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  desktop.works = false;
  await answer(question, true);
  assert.match((await next("error")).message, /changed/);
  assert.deepEqual(sent, []);
});

test("it does not click if the target looks different", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  desktop.picture = "different";
  await answer(question, true);
  assert.match((await next("error")).message, /changed/);
  assert.deepEqual(sent, []);
});

test("the AI sees only the display with the panel", async (t) => {
  const { desktop, next, ask } = await open(t);
  await ask("look");
  await next("done");
  assert.equal(desktop.captures.length, 1);
  assert.match(desktop.captures[0], /^grim -o DP-2 /);
});

test("the AI cannot type into a window on a different display", async (t) => {
  const { desktop, sent, next, send, ask } = await open(t);
  desktop.active = "0xa";
  await send({ action: "open", display: "DP-2" });
  await ask("write hello");
  assert.match((await next("error")).message, /window has focus/);
  assert.deepEqual(sent, []);
});

test("without the name of the display, Opensky refuses two displays", async (t) => {
  const { desktop, next, send, ask } = await open(t);
  await send({ action: "open" });
  await ask("save it");
  assert.match((await next("error")).message, /single active output/);
  assert.deepEqual(desktop.captures, []);
});

test("a scroll from the bar goes to the active window", async (t) => {
  const { events, sent, places, next, ask } = await open(t, { settings: {}, providers: undefined });
  await ask("scroll down");
  await next("done");
  assert.deepEqual(sent, ["scroll"]);
  assert.deepEqual(places, [{ x: 3180, y: 560, window: "0xb" }]);
  assert.ok(!events.some((event) => event.type === "question"));
});

test("a click command never moves the pointer", async (t) => {
  const { sent, places, next, ask } = await open(t, { settings: {}, providers: undefined });
  await ask("click");
  await next("done");
  assert.deepEqual(sent, ["click"]);
  assert.deepEqual(places, [{ x: 2000, y: 10, window: "0xb" }]);
});

test("a request waits until the panel is closed", async (t) => {
  const { desktop, sent, next, send } = await open(t, { settings: {}, providers: undefined });
  const asked = send({ action: "ask", text: "scroll down" });
  await sleep(150);
  assert.deepEqual(sent, []);
  desktop.closePanel();
  await asked;
  await next("done");
  assert.deepEqual(sent, ["scroll"]);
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
