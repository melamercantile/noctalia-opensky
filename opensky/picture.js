// A picture of the place that Opensky wants to click, with a cross on it.
"use strict";

const { crc32, deflateSync } = require("node:zlib");

const WIDTH = 400;
const HEIGHT = 160;
const RED = [255, 0, 0];
const WHITE = [255, 255, 255];

// `run` starts grim. The target is in the middle of the picture, but not near an edge of
// the display, because the picture never shows a different display.
async function pictureOf({ x, y }, display, run, signal) {
  const left = within(x - WIDTH / 2, display.x, display.width - WIDTH);
  const top = within(y - HEIGHT / 2, display.y, display.height - HEIGHT);
  const area = `${left},${top} ${WIDTH}x${HEIGHT}`;
  const ppm = await run("grim", ["-g", area, "-t", "ppm", "-"], signal);
  const [header, ...size] = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(
    ppm.toString("latin1", 0, 40),
  );
  const [width, height] = size.map(Number);
  const pixels = Buffer.from(ppm.subarray(header.length));
  // With a scaled display, the picture has more pixels than the area.
  const at = (distance) => Math.round((distance * width) / WIDTH);
  drawCross(pixels, width, height, at(x - left), at(y - top));
  return png(pixels, width, height);
}

const within = (value, start, room) =>
  Math.min(start + room, Math.max(start, value));

// The lines stop before the target, so that it stays visible.
function drawCross(pixels, width, height, x, y) {
  function dot(column, row, color) {
    if (column >= 0 && column < width && row >= 0 && row < height)
      pixels.set(color, (row * width + column) * 3);
  }
  for (let along = 8; along < 45; along++)
    for (let across = -2; across <= 2; across++)
      for (const side of [-along, along]) {
        const color = Math.abs(across) === 2 ? WHITE : RED;
        dot(x + side, y + across, color);
        dot(x + across, y + side, color);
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
