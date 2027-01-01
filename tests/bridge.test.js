"use strict";
// The contract between the plugin and Opensky. No display, no AI and no network:
//   ELECTRON_RUN_AS_NODE=1 opensky tests/bridge.test.js

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { isDeepStrictEqual } = require("node:util");
const zlib = require("node:zlib");
const { createBridge } = require("../opensky/bridge.js");
const { systemLanguage } = require("../opensky/voice.js");

const app =
  process.env.OPENSKY_APP ||
  path.join(path.dirname(process.execPath), "resources", "app.asar", "app");
const { linux } = require(path.join(app, "linux.js"));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// With this variable, Opensky uses its part for Hyprland.
process.env.HYPRLAND_INSTANCE_SIGNATURE = "test";

// Two displays, each with a bar of 40 pixels. The panel is on DP-2, above the window 0xc.
function simulatedHyprland() {
  const monitor = (id, name, workspace) => ({
    id,
    name,
    focused: id === 0,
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
    xwayland: false,
  });
  const desktop = {
    monitors: [monitor(0, "DP-1", 1), monitor(1, "DP-2", 6)],
    windows: [
      window("0xa", 0, 1, 0, 1920),
      window("0xb", 1, 6, 2520, 1320),
      window("0xc", 1, 6, 1920, 600),
    ],
    active: "0xb",
    pointer: { x: 2000, y: 10 }, // on the bar of DP-2
    panel: true,
    panelName: "noctalia-attached-panel",
    works: true, // Hyprland does what the bridge asks
    reply: "ok",
    picture: "same",
    captures: [], // the arguments of each screenshot
    sent: [], // the clicks, the keys and the scroll distances that arrive
    places: [], // the pointer and the active window, each time that one of them is new
    async duringInput() {}, // for the tests, with the name of the input
    window,
  };
  desktop.receive = (input) => {
    desktop.sent.push(input);
    const place = { ...desktop.pointer, window: desktop.active };
    if (!isDeepStrictEqual(place, desktop.places.at(-1))) desktop.places.push(place);
  };
  // With follow_mouse = 1, the window below the pointer gets the keyboard. The last window
  // of the list is the highest one.
  function move(x, y) {
    desktop.pointer = { x, y };
    const below = desktop.windows.findLast(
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
        const { at, size } = desktop.windows.find((w) => w.address === address);
        move(at[0] + size[0] / 2, at[1] + size[1] / 2);
        desktop.active = address;
      } else if (point && desktop.works) move(Number(point[1]), Number(point[2]));
      return desktop.reply + "\n";
    }
    const panel = [{ namespace: desktop.panelName }];
    const answers = {
      monitors: desktop.monitors,
      clients: desktop.windows.map((w, index) => ({
        ...w,
        focusHistoryID: w.address === desktop.active ? 0 : index + 1,
      })),
      cursorpos: desktop.pointer,
      activewindow: desktop.windows.find((w) => w.address === desktop.active) ?? {},
      layers: {
        "DP-1": { levels: { 2: [] } },
        "DP-2": { levels: { 2: desktop.panel ? panel : [] } },
      },
    };
    return JSON.stringify(answers[text]);
  };
  // Opensky starts these programs, for example "wlrctl pointer click left". It starts one
  // wtype for each letter, and gives it the letter as stdin.
  desktop.exec = async (file, args, stdin, signal) => {
    const { sent } = desktop;
    if (file === "hyprctl") return desktop.hyprctl(...args);
    if (file === "wlrctl") {
      desktop.receive(args.slice(1).join(" "));
      return desktop.duringInput(args[1]);
    }
    if (file === "wtype") {
      if (sent.at(-1)?.startsWith("type ")) sent.push(sent.pop() + stdin);
      else desktop.receive("type " + stdin);
      await desktop.duringInput(stdin);
      // The signal ends the program, so this key has no end.
      if (signal?.aborted) sent.push("the window repeats " + stdin);
      return;
    }
    if (file !== "grim") throw Error(file + " is not installed");
    desktop.captures.push([file, ...args].join(" "));
    if (desktop.panel) desktop.captures.push("the panel is in this picture");
    const [x, y, width, height] = args[1].split(/[ ,x]/).map(Number);
    // Each button changes its colour below the pointer.
    const { pointer } = desktop;
    const hover =
      pointer.x >= x && pointer.y >= y && pointer.x < x + width && pointer.y < y + height;
    if (!args.includes("ppm"))
      return Buffer.from(
        (desktop.blink?.(args) ? "no cursor" : desktop.picture) + (hover ? " below the pointer" : ""),
      );
    return Buffer.concat([
      Buffer.from(`P6\n${width} ${height}\n255\n`),
      Buffer.alloc(width * height * 3, 100),
    ]);
  };
  return desktop;
}

// What the simulated AI does for each request.
const plans = {
  "copy the corner": [
    { action: "click", x: 500, y: 300 },
    { action: "copy_region", x: 0, y: 0, w: 500, h: 500 },
  ],
  "film it": [{ action: "record", seconds: 2 }],
  "save it": [{ action: "click", x: 500, y: 300 }],
  "open the corner menu": [{ action: "click", x: 0, y: 1000 }],
  "save both": [
    { action: "click", x: 500, y: 300 },
    { action: "click", x: 700, y: 300 },
  ],
  "write hello": [{ action: "type", text: "hello" }],
};

async function open(
  t,
  { settings = { provider: "openrouter", apiKey: "secret-key" }, ...options } = {},
) {
  const desktop = simulatedHyprland();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-"));
  const { sent, places } = desktop;
  const events = [];
  const models = []; // the key of each conversation
  const state = { ended: null };
  class Model {
    constructor(key, callbacks) {
      this.callbacks = callbacks;
      models.push(key);
      state.preferences = callbacks.preferences;
    }
    async ask(text) {
      const { act, done, frame } = this.callbacks;
      if (text === "talk") return done("a".repeat(100_000));
      if (text === "look") await frame();
      else state.result = await act(plans[text]);
      done("Finished: " + text);
    }
    fail(message) {
      this.callbacks.error(message);
    }
    interrupt() {}
    close() {}
  }
  const helpers = []; // the programs that extras.js starts
  const bridge = createBridge({
    app,
    extras: {
      folder: () => folder,
      async run(file, args, { input, seconds, signal }) {
        helpers.push([file, ...args].join(" ").replace(folder, ""));
        if (file === "wl-copy") state.clipboard = input.toString();
        else if (!state.broken) fs.writeFileSync(args.at(-1), "video");
        if (seconds) await sleep(state.seconds ?? 0);
        signal?.throwIfAborted();
      },
    },
    folder,
    hyprctl: desktop.hyprctl,
    exec: desktop.exec,
    stdout: {
      write(line) {
        if (!line.trim()) return;
        const event = JSON.parse(line);
        events.push(event);
        // The panel opens, and the person moves the pointer to a button.
        if (event.type === "question")
          Object.assign(desktop, { panel: true, pointer: { x: 2050, y: 200 } });
        if (event.type === "answered") desktop.closePanel();
      },
    },
    exit: (code) => (state.ended = code),
    patience: 200,
    providers: { openrouter: { env: "OPENROUTER_API_KEY", Client: () => Model } },
    driver: linux(process.env, desktop.exec),
    ...options,
  });
  t.after(() => {
    bridge.end(0);
    fs.rmSync(folder, { recursive: true });
  });

  let read = 0;
  async function next(type) {
    for (const end = Date.now() + 4000; Date.now() < end; await sleep(5))
      while (read < events.length) {
        const event = events[read++];
        if (event.type === type) return event;
      }
    throw Error(`No event "${type}" in ${JSON.stringify(events).slice(0, 2000)}`);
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
  // The person sends a request in the panel. The panel closes after the reply.
  const askOpen = (text) => {
    desktop.panel = true;
    return send({ action: "ask", text });
  };
  const ask = async (text) => {
    await askOpen(text);
    desktop.closePanel();
  };
  const answer = ({ id }, allow) => send({ action: "answer", id, allow });
  return { desktop, events, folder, helpers, sent, places, models, state, next, send, askOpen, ask, answer };
}
const noAI = { settings: {}, providers: undefined };

test("a click waits for a person, and Allow sends it", async (t) => {
  const { sent, places, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  assert.equal(question.steps[0].text, "click at 50% across, 30% down");
  assert.deepEqual(sent, []);
  await answer(question, true);
  assert.equal((await next("done")).text, "Finished: save it");
  assert.deepEqual(sent, ["click left"]);
  assert.deepEqual(places, [{ x: 2880, y: 324, window: "0xb" }]);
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

test("the question shows the place of the click with a cross", async (t) => {
  const { desktop, folder, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  // The target is (1920 + 960, 324).
  assert.ok(desktop.captures.includes("grim -g 2680,244 400x160 -t ppm -"));
  const { picture } = question.steps[0];
  assert.equal(fs.statSync(picture).mode & 0o777, 0o600);
  const png = fs.readFileSync(picture);
  assert.equal(png.toString("latin1", 1, 4), "PNG");
  const data = png.indexOf("IDAT");
  const rows = zlib.inflateSync(png.subarray(data + 4, data + 4 + png.readUInt32BE(data - 4)));
  const pixel = (x, y) => [...rows.subarray(y * 1201 + 1 + x * 3, y * 1201 + 4 + x * 3)];
  assert.deepEqual(pixel(200, 80), [100, 100, 100]);
  assert.deepEqual(pixel(220, 80), [255, 0, 0]);
  assert.deepEqual(pixel(200, 60), [255, 0, 0]);
  await answer(question, true);
  await next("done");
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("the picture never shows a different display", async (t) => {
  const { desktop, next, ask, answer } = await open(t);
  await ask("open the corner menu");
  const question = await next("question");
  assert.ok(desktop.captures.includes("grim -g 1920,920 400x160 -t ppm -"));
  await answer(question, false);
  await next("error");
});

test("two clicks have two pictures", async (t) => {
  const { sent, next, ask, answer } = await open(t);
  await ask("save both");
  const question = await next("question");
  assert.equal(new Set(question.steps.map((step) => step.picture)).size, 2);
  await answer(question, true);
  await next("done");
  assert.deepEqual(sent, ["click left", "click left"]);
});

test("it asks again if the first click changes the target of the second one", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  desktop.duringInput = async () => (desktop.picture = "a menu");
  await ask("save both");
  await answer(await next("question"), true);
  const again = await next("question");
  assert.deepEqual(sent, ["click left"]);
  assert.equal(again.steps.length, 1);
  await answer(again, false);
  assert.match((await next("error")).message, /cancelled/i);
  assert.deepEqual(sent, ["click left"]);
});

test("after Allow, it types into the window that was active before", async (t) => {
  const { sent, places, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  assert.deepEqual(question.steps, [{ text: 'type "hello"' }]);
  await answer(question, true);
  await next("done");
  assert.deepEqual(sent, ["type hello"]);
  assert.equal(places[0].window, "0xb");
});

test("that window gets the keyboard also if a floating window is at the pointer", async (t) => {
  const { desktop, sent, places, next, ask, answer } = await open(t);
  desktop.pointer = { x: 2600, y: 100 };
  await ask("write hello");
  const question = await next("question");
  desktop.windows.push({ ...desktop.window("0xf", 1, 6, 2520, 300), size: [300, 300] });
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

test("if the active window is on a different display, it uses the last window here", async (t) => {
  const { desktop, sent, places, next, ask, answer } = await open(t);
  desktop.windows.reverse(); // the last used window on DP-2 is 0xc
  desktop.active = "0xa";
  await ask("write hello");
  await answer(await next("question"), true);
  await next("done");
  assert.deepEqual(sent, ["type hello"]);
  assert.equal(places[0].window, "0xc");
});

test("it stops typing if the person opens the panel", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  desktop.duringInput = async () => (desktop.panel = true);
  await answer(question, true);
  assert.match((await next("error")).message, /changed/);
  assert.deepEqual(sent, ["type h"]);
});

test("Stop does not end wtype in the middle of a key", async (t) => {
  const { desktop, sent, next, send, ask, answer } = await open(t);
  desktop.duringInput = async (letter) => letter === "e" && send({ action: "stop" });
  await ask("write hello");
  await answer(await next("question"), true);
  assert.match((await next("error")).message, /cancelled/i);
  assert.deepEqual(sent, ["type he"]);
});

test("without an active window, the pointer goes back before a click", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  desktop.windows.length = 1; // only the window on DP-1
  desktop.active = "0xa";
  await ask("save it");
  const question = await next("question");
  desktop.pointer = { x: 2880, y: 324 }; // the button Allow is above the target
  await answer(question, true);
  await next("done");
  assert.deepEqual(sent, ["click left"]);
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

for (const name of ["noctalia-attached-panel", "noctalia-panel"])
  test(`the AI sees only the display with the panel, and not the panel (${name})`, async (t) => {
    const { desktop, next, askOpen } = await open(t);
    desktop.panelName = name;
    await askOpen("look");
    await sleep(150);
    assert.deepEqual(desktop.captures, []);
    desktop.closePanel();
    await next("done");
    assert.equal(desktop.captures.length, 1);
    assert.match(desktop.captures[0], /^grim -o DP-2 /);
  });

test("the AI gets a PNG picture if grim cannot make a JPEG picture", async (t) => {
  let frame;
  class Model {
    constructor(_, callbacks) {
      this.callbacks = callbacks;
    }
    async ask() {
      frame = await this.callbacks.frame();
      this.callbacks.done("Finished");
    }
    interrupt() {}
    close() {}
  }
  const desktop = simulatedHyprland();
  const commands = [];
  const exec = async (file, args, ...rest) => {
    if (file !== "grim") return desktop.exec(file, args, ...rest);
    commands.push(args.join(" "));
    if (args.includes("jpeg")) throw Error("grim failed.");
    return Buffer.from("89504e470d0a1a0a", "hex");
  };
  const { next, ask } = await open(t, {
    exec,
    providers: { openrouter: { env: "OPENROUTER_API_KEY", Client: () => Model } },
  });
  desktop.panel = false;
  await ask("look");
  await next("done");
  assert.deepEqual(commands, ["-o DP-2 -s 0.75 -t jpeg -q 78 -", "-o DP-2 -s 0.75 -t png -"]);
  assert.match(frame, /^data:image\/png;base64,iVBOR/);
});

test("a panel that stays open ends the request", async (t) => {
  const { desktop, next, askOpen } = await open(t, { panelMs: 100 });
  await askOpen("look");
  assert.match((await next("error")).message, /panel is still open/);
  assert.deepEqual(desktop.captures, []);
});

test("the AI cannot type into a window on a different display", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  await ask("write hello");
  const question = await next("question");
  desktop.works = false;
  desktop.pointer = { x: 500, y: 500 };
  await answer(question, true);
  assert.match((await next("error")).message, /window answered|changed/);
  assert.deepEqual(sent, []);
});

test("a display that is gone ends the request", async (t) => {
  const { desktop, next, askOpen } = await open(t);
  await askOpen("look");
  desktop.monitors.pop();
  desktop.closePanel();
  assert.match((await next("error")).message, /display with the panel is gone/);
  assert.deepEqual(desktop.captures, []);
});

test("without an open panel, a request belongs to the display with the focus", async (t) => {
  const { desktop, next, send } = await open(t);
  desktop.closePanel();
  await send({ action: "ask", text: "look" });
  await next("done");
  assert.match(desktop.captures[0], /^grim -o DP-1 /);
});

test("a scroll from the bar goes to the active window", async (t) => {
  const { events, sent, places, next, ask } = await open(t, noAI);
  await ask("scroll down");
  await next("done");
  assert.deepEqual(sent, Array(6).fill("scroll 15 0")); // six steps of a mouse wheel
  assert.deepEqual(places, [{ x: 3180, y: 560, window: "0xb" }]);
  assert.ok(!events.some((event) => event.type === "question"));
});

test("Hyprland without a Lua configuration gives a clear problem", async (t) => {
  const { desktop, sent, next, ask } = await open(t, noAI);
  desktop.reply = "current config provider doesn't support dispatch";
  await ask("scroll down");
  assert.match((await next("error")).message, /Hyprland: .*support dispatch/);
  assert.deepEqual(sent, []);
});

test("a scroll does not go to a different display", async (t) => {
  const { desktop, places, next, ask } = await open(t, noAI);
  Object.assign(desktop, { active: "0xa", pointer: { x: 500, y: 500 } });
  await ask("scroll down");
  await next("done");
  assert.deepEqual(places, [{ x: 3180, y: 560, window: "0xb" }]);
});

test("a scroll stays above the window below the pointer", async (t) => {
  const { desktop, places, next, ask } = await open(t, noAI);
  desktop.pointer = { x: 2000, y: 700 };
  await ask("scroll down");
  await next("done");
  assert.deepEqual(places, [{ x: 2000, y: 700, window: "0xc" }]);
});

test("a click command never moves the pointer", async (t) => {
  const { sent, places, next, ask } = await open(t, noAI);
  await ask("click");
  await next("done");
  assert.deepEqual(sent, ["click left"]);
  assert.deepEqual(places, [{ x: 2000, y: 10, window: "0xb" }]);
});

test("Stop closes a question, and a late Allow has no effect", async (t) => {
  const { sent, next, send, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  await send({ action: "stop" });
  assert.match((await next("error")).message, /cancelled/i);
  await next("answered");
  await answer(question, true);
  await sleep(150);
  assert.deepEqual(sent, []);
});

test("Stop works before the request is at Opensky, and the next request works", async (t) => {
  const { desktop, sent, state, next, send, askOpen, ask } = await open(t, noAI);
  await askOpen("scroll down");
  await send({ action: "stop" });
  assert.match((await next("error")).message, /cancelled/i);
  desktop.closePanel();
  await sleep(100);
  assert.deepEqual(sent, []);
  await ask("scroll down");
  await next("done");
  assert.equal(sent.length, 6);
  assert.equal(state.ended, null);
});

test("Stop without a request does nothing", async (t) => {
  const { state, send } = await open(t);
  await send({ action: "stop" });
  await sleep(100);
  assert.equal(state.ended, null);
});

test("a second request does not disturb the first one", async (t) => {
  const { sent, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  await ask("look");
  assert.match((await next("error")).message, /still works/);
  await answer(question, true);
  assert.equal((await next("done")).text, "Finished: save it");
  assert.deepEqual(sent, ["click left"]);
});

test("a request after the first one continues the conversation", async (t) => {
  const { sent, models, next, ask, answer } = await open(t);
  for (const text of ["save it", "write hello"]) {
    await ask(text);
    await answer(await next("question"), true);
    await next("done");
  }
  assert.deepEqual(sent, ["click left", "type hello"]);
  assert.equal(models.length, 1);
});

test("without an AI, a request that needs one gives an error", async (t) => {
  const { sent, next, ask } = await open(t, noAI);
  await ask("save it");
  assert.match((await next("error")).message, /provider/i);
  assert.deepEqual(sent, []);
});

// The panel shows its own text for a problem with a code, because the text of Opensky names
// environment variables.
test("without an AI, a key in the environment is not used", async (t) => {
  process.env.OPENROUTER_API_KEY = "key-of-the-person";
  t.after(() => delete process.env.OPENROUTER_API_KEY);
  const { desktop, models, next, ask } = await open(t, { settings: {} });
  await ask("look");
  assert.equal((await next("error")).code, "provider");
  assert.deepEqual([models, desktop.captures], [[], []]);
});

test("without an API key, commands work, and the AI needs the key", async (t) => {
  const { sent, next, ask } = await open(t, { settings: { provider: "openrouter", apiKey: "" } });
  await ask("scroll down");
  await next("done");
  assert.equal(sent.length, 6);
  await ask("look");
  assert.equal((await next("error")).code, "key");
});

test("a key in the environment is used for the AI that the person chose", async (t) => {
  process.env.OPENROUTER_API_KEY = "key-of-the-person";
  t.after(() => delete process.env.OPENROUTER_API_KEY);
  const { models, next, ask } = await open(t, { settings: { provider: "openrouter", apiKey: "" } });
  await ask("look");
  await next("done");
  assert.deepEqual(models, ["key-of-the-person"]);
});

test("on a different compositor, each request gives one clear problem", async (t) => {
  delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
  t.after(() => (process.env.HYPRLAND_INSTANCE_SIGNATURE = "test"));
  const { events, state, next, send } = await open(t);
  for (let i = 0; i < 2; i++) {
    await send({ action: "ask", text: "scroll down" });
    assert.equal((await next("error")).code, "hyprland");
  }
  assert.equal(events.filter((event) => event.type === "error").length, 2);
  assert.equal(state.ended, null);
});

test("a cursor that blinks in the target does not stop a click", async (t) => {
  const { desktop, sent, next, ask, answer } = await open(t);
  await ask("save it");
  const question = await next("question");
  // The cursor is gone in the picture directly before the click, and then it comes back.
  let crops = 0;
  desktop.blink = (args) => args.includes("-l") && ++crops === 2;
  await answer(question, true);
  await next("done");
  assert.ok(crops > 2);
  assert.deepEqual(sent, ["click left"]);
});

test("the commands for a screenshot and a recording", async (t) => {
  const { desktop, folder, helpers, models, state, next, ask } = await open(t);
  await ask("screenshot");
  assert.equal((await next("done")).code, "screenshot");
  assert.equal(desktop.captures.at(-1), "grim -g 1920,0 1920x1080 -t png -l 1 -");
  assert.match(state.clipboard, /^same/);
  await ask("record 2");
  assert.equal((await next("mode")).mode, "recording");
  assert.equal((await next("mode")).mode, "working");
  const done = await next("done");
  assert.equal(done.code, "recording");
  assert.equal(path.dirname(done.file), folder);
  assert.match(helpers[1], /^wf-recorder -o DP-2 .* -f \/Opensky-\d+\.webm$/);
  await ask("scroll down");
  assert.equal((await next("done")).code, undefined);
  assert.deepEqual(models, []);
});

test("the AI can copy a region, and must ask before a recording", async (t) => {
  const { helpers, sent, state, next, ask, answer } = await open(t);
  await ask("copy the corner");
  await answer(await next("question"), true);
  await next("done");
  assert.deepEqual(sent, ["click left"]);
  assert.match(state.result, /Screenshot copied/);
  await ask("film it");
  const question = await next("question");
  assert.equal(question.steps[0].text, "record the screen for 2 s");
  await answer(question, false);
  await next("error");
  assert.deepEqual(helpers, ["wl-copy --type image/png"]);
  await ask("film it");
  await answer(await next("question"), true);
  await next("done");
  assert.match(state.result, /^Saved Opensky-\d+\.webm$/);
});

test("a recording that fails or stops leaves no file", async (t) => {
  const { folder, state, next, ask, send } = await open(t);
  state.broken = true;
  await ask("record 2");
  assert.match((await next("error")).message, /no recording/);
  Object.assign(state, { broken: false, seconds: 200 });
  await ask("record 2");
  await next("mode");
  await send({ action: "stop" });
  assert.equal((await next("error")).message, "Cancelled");
  await sleep(300);
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("the instructions go to the AI", async (t) => {
  const settings = { provider: "openrouter", apiKey: "k", instructions: "Answer in Italian." };
  const { state, next, ask } = await open(t, { settings });
  await ask("look");
  await next("done");
  assert.match(state.preferences, /Answer in Italian\.$/);
});

test("without questions, the click comes immediately", async (t) => {
  const settings = { provider: "openrouter", apiKey: "k", ask: false };
  const { events, sent, next, ask } = await open(t, { settings });
  await ask("save it");
  await next("done");
  assert.deepEqual(sent, ["click left"]);
  assert.ok(!events.some((event) => event.type === "question"));
});

// A microphone with a quiet room, 0.6 seconds of a loud tone, and a quiet room again.
function simulatedMicrophone(loud = 4000) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  let block = 0;
  const timer = setInterval(() => {
    const level = block > 20 && block < 50 ? loud : 20;
    const sound = Buffer.alloc(640);
    for (let i = 0; i < 320; i++) sound.writeInt16LE(Math.round(Math.sin(i / 3) * level), i * 2);
    block++;
    child.stdout.emit("data", sound);
  }, 1);
  child.kill = () => clearInterval(timer);
  return child;
}
const speech = path.join(app, "..", "..", "whisper");
const noSpeech = fs.existsSync(speech) ? false : "this package has no speech program";

test("the speech program of Opensky hears no words in a tone", { skip: noSpeech }, async (t) => {
  const { events, next, send } = await open(t, { speech, microphone: simulatedMicrophone });
  await send({ action: "listen" });
  assert.equal((await next("mode")).mode, "listening");
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(50))
    if (events.some(({ type }) => type === "error" || type === "heard")) break;
  assert.equal(events.find(({ type }) => type === "error")?.code, "no_speech");
});

test("Stop ends the microphone, and a quiet room is no request", { skip: noSpeech }, async (t) => {
  const { next, send } = await open(t, { speech, microphone: () => simulatedMicrophone(20) });
  await send({ action: "listen" });
  await next("mode");
  await send({ action: "stop" });
  assert.equal((await next("error")).message, "Cancelled");
  await send({ action: "listen" });
  await next("mode");
  assert.equal((await next("error")).code, "no_speech");
});

test("the voice language is the one of the system", () => {
  assert.equal(systemLanguage({ LANG: "it_IT.UTF-8" }), "it");
  assert.equal(systemLanguage({ LANG: "it_IT.UTF-8", LC_ALL: "en_US.UTF-8" }), "en");
  assert.equal(systemLanguage({ LANG: "C.UTF-8" }), "auto");
  assert.equal(systemLanguage({}), "auto");
});

test("a request is not for the window of Opensky", async (t) => {
  const { desktop, places, next, ask } = await open(t);
  desktop.windows.push({ ...desktop.window("0xd", 1, 6, 2600, 400), class: "opensky" });
  desktop.active = "0xd";
  await ask("scroll down");
  await next("done");
  assert.notEqual(places[0].window, "0xd");
});

test("a package without the speech program tells it", async (t) => {
  const { next, send } = await open(t);
  await send({ action: "listen" });
  assert.equal((await next("error")).code, "voice");
});

test("a long answer is cut", async (t) => {
  const { next, ask } = await open(t);
  await ask("talk");
  assert.equal((await next("done")).text.length, 10_001);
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

test("quit gets a reply, and then the program ends", async (t) => {
  const { state, send } = await open(t);
  assert.equal(await send({ action: "quit" }), 204);
  await sleep(100);
  assert.equal(state.ended, 0);
});

// Starts bridge.js in the same way as Noctalia, and waits for its first event.
async function startProgram(t) {
  const file = path.join(__dirname, "..", "opensky", "bridge.js");
  const program = execFile(process.execPath, [file]);
  t.after(() => program.kill());
  const line = await new Promise((resolve) =>
    program.stdout.on("data", (text) => text.includes("ready") && resolve(text)),
  );
  return { program, ...JSON.parse(line) };
}

test("the real program starts, and it ends after quit", async (t) => {
  const { program, address, key } = await startProgram(t);
  const { status } = await fetch(address, {
    method: "POST",
    headers: { Authorization: "Bearer " + key },
    body: '{"action":"quit"}',
  });
  assert.equal(status, 204);
  assert.deepEqual(await once(program, "close"), [0, null]);
});

test("the real program ends if Noctalia is gone", { timeout: 8000 }, async (t) => {
  const { program } = await startProgram(t);
  program.stdout.destroy();
  assert.deepEqual(await once(program, "exit"), [0, null]);
});

test("catalog.toml has the data of plugin.toml", () => {
  const lines = (...file) =>
    fs.readFileSync(path.join(__dirname, "..", ...file), "utf8").split("\n");
  const manifest = lines("opensky", "plugin.toml");
  for (const line of lines("catalog.toml").filter((text) => text.includes(" = ")))
    assert.ok(manifest.includes(line), line);
});

test("the program ends when nobody uses it", async (t) => {
  const { state } = await open(t, { idleMs: 60 });
  await sleep(200);
  assert.equal(state.ended, 0);
});
