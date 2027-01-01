// Turns speech into text on this computer, with the Whisper program that is in Opensky. The
// sound is only in the memory, and it never goes to an AI.
"use strict";

const { spawn } = require("node:child_process");

const RATE = 16_000;
const BLOCK_MS = 20;
const BLOCK = (RATE * 2 * BLOCK_MS) / 1000; // bytes: 16 bits, one channel
const QUIET_MS = 1200; // the end of a request, as in Opensky
const START_MS = 10_000; // the time to start
const LONGEST_MS = 120_000;
const BEFORE_MS = 400; // the sound before the first loud block

// Typical commands, for a language that the small model of Opensky hears badly. Of 14 short
// Italian requests, it heard 2 correctly without them, and 8 with them.
const HINTS = {
  it: "Scorri giù. Scorri su. Apri la calcolatrice. Apri i download. Seleziona tutto. Nuova scheda.",
};
const SHORT_MS = 4000;

// The language of the system, for example "it" from it_IT.UTF-8.
const systemLanguage = ({ LC_ALL, LC_MESSAGES, LANG } = process.env) =>
  /^([a-z]{2})_/.exec(LC_ALL || LC_MESSAGES || LANG)?.[1] ?? "auto";

// A problem with a text in the translations of the plugin.
const problem = (code, message) => Object.assign(Error(message), { problem: code });

function loudness(block) {
  let sum = 0;
  for (let i = 0; i + 1 < block.length; i += 2) sum += block.readInt16LE(i) ** 2;
  return Math.sqrt(sum / (block.length / 2));
}

// Finds the start and the end of the speech. The room is as loud as the most quiet part of
// the last three seconds. At the start, a person can speak immediately, so there is a limit.
function createDetector() {
  const levels = [];
  let loud = 0;
  let first = null; // the block where the speech starts
  let quiet = 0;
  return (block) => {
    levels.push(loudness(block));
    const recent = levels.slice(-150);
    const parts = [];
    for (let i = 0; i + 10 <= recent.length; i += 10)
      parts.push(recent.slice(i, i + 10).reduce((a, b) => a + b) / 10);
    const room = Math.min(...parts, levels.length < 150 ? 200 : Infinity);
    const isLoud = levels.at(-1) > Math.max(200, room * 3);
    loud = isLoud ? loud + 1 : Math.max(0, loud - 1);
    if (first === null && loud >= 5)
      first = Math.max(0, levels.length - 5 - BEFORE_MS / BLOCK_MS);
    quiet = isLoud ? 0 : quiet + 1;
    return { first, ended: first !== null && quiet * BLOCK_MS >= QUIET_MS };
  };
}

function wav(sound) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + sound.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(sound.length, 40);
  return Buffer.concat([header, sound]);
}

const microphone = () =>
  spawn("pw-record", ["--raw", "--rate", String(RATE), "--channels", "1", "--format", "s16", "-"], {
    stdio: ["ignore", "pipe", "ignore"],
  });

// Records until the person stops, or until `finished` resolves.
function record({ signal, finished, open = microphone }) {
  return new Promise((resolve, reject) => {
    const detect = createDetector();
    const child = open();
    let sound = Buffer.alloc(0);
    let used = 0;
    let first = null;
    let silent = null;
    const end = (error) => {
      clearTimeout(silent);
      signal.removeEventListener("abort", stopped);
      child.kill();
      if (error) return reject(error);
      if (first === null) return reject(problem("no_speech", "No speech."));
      resolve(sound.subarray(first * BLOCK));
    };
    const stopped = () => end(Error("Cancelled"));
    const broken = () => end(problem("microphone", "The microphone does not work."));
    const wait = () => {
      clearTimeout(silent);
      silent = setTimeout(broken, 5000);
    };
    wait();
    signal.addEventListener("abort", stopped, { once: true });
    finished.then(() => end());
    child.once("error", broken);
    child.once("exit", broken);
    child.stdout.on("data", (data) => {
      wait();
      sound = Buffer.concat([sound, data]);
      for (; used + BLOCK <= sound.length; used += BLOCK) {
        const state = detect(sound.subarray(used, used + BLOCK));
        first = state.first;
        const ms = (used / BLOCK) * BLOCK_MS;
        if (state.ended || ms > LONGEST_MS || (first === null && ms > START_MS)) return end();
      }
    });
  });
}

// `server` is the WhisperServer of Opensky.
function createVoice({ server, language, open }) {
  language ||= systemLanguage();

  async function read(address, sound, signal, prompt) {
    const form = new FormData();
    form.append("file", new Blob([wav(sound)], { type: "audio/wav" }), "speech.wav");
    const options = { response_format: "json", temperature: "0", translate: "false", language };
    if (prompt) options.prompt = prompt;
    for (const [name, value] of Object.entries(options)) form.append(name, value);
    const response = await fetch(address + "/inference", {
      method: "POST",
      body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
    if (!response.ok) throw Error("The speech program failed.");
    // Whisper writes a sound that is not speech in brackets, for example [BEEP] or (music).
    const text = (await response.json()).text
      .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(text)) throw problem("no_speech", "No speech.");
    return text;
  }

  async function listen({ signal, finished }) {
    if (!server?.available())
      throw problem("voice", "This copy of Opensky has no speech program.");
    const started = server.start(); // the first start needs a moment, so not after the speech
    started.catch(() => {});
    const sound = await record({ signal, finished, open });
    const address = await started;
    const text = await read(address, sound, signal);
    // With a hint, Whisper can write a command that nobody said. So it gets the hint only after
    // it heard words without it.
    const short = (sound.length / BLOCK) * BLOCK_MS < SHORT_MS;
    return short && HINTS[language] ? read(address, sound, signal, HINTS[language]) : text;
  }
  return { listen, close: () => server?.close() };
}

module.exports = { createVoice, systemLanguage };
