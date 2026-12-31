// A picture of the place that Opensky wants to click, with a cross on it.
"use strict";

const { crc32, deflateSync } = require("node:zlib");

const WIDTH = 400;
const HEIGHT = 160;
const RED = [255, 0, 0];
const WHITE = [255, 255, 255];

// `run` starts grim. The part of the picture that is not on a display is black.
async function pictureOf({ x, y }, run, signal) {
  const area = `${x - WIDTH / 2},${y - HEIGHT / 2} ${WIDTH}x${HEIGHT}`;
  const ppm = await run("grim", ["-g", area, "-t", "ppm", "-"], signal);
  // With a scaled display, the picture has more pixels than the area.
  const [header, width, height] = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(
    ppm.toString("latin1", 0, 40),
  );
  const pixels = Buffer.from(ppm.subarray(header.length));
  drawCross(pixels, Number(width), Number(height));
  return png(pixels, Number(width), Number(height));
}

// The lines stop before the middle, so that the target stays visible.
function drawCross(pixels, width, height) {
  const [x, y] = [width >> 1, height >> 1];
  for (let along = 8; along < 45; along++)
    for (let across = -2; across <= 2; across++)
      for (const side of [-along, along]) {
        const color = Math.abs(across) === 2 ? WHITE : RED;
        pixels.set(color, ((y + across) * width + x + side) * 3);
        pixels.set(color, ((y + side) * width + x + across) * 3);
      }
}

// The smallest PNG file: 8 bits for each color, no filter.
function png(pixels, width, height) {
  const row = width * 3;
  const rows = Buffer.alloc((row + 1) * height);
  for (let y = 0; y < height; y++)
    pixels.copy(rows, y * (row + 1) + 1, y * row, (y + 1) * row);
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", Buffer.from([...size, 8, 2, 0, 0, 0])),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name), data]);
  const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

module.exports = { pictureOf };
