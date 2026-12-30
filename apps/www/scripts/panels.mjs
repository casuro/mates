// Paints the five soft backgrounds behind the product pictures, from code alone.
// Run from apps/www: bun run panels [name ...]
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const W = 2400;
const H = 1400;
const OUT = fileURLToPath(new URL("../public/panels/", import.meta.url));
const LIMIT = 195_000;

const hash = (x, y, s) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967295;
};
const ease = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const smooth = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Smooth noise in -1..1. Each row of cells is shifted sideways, so brush
// strokes start and end at different places and no column shows.
function noise(x, y, s) {
  const yi = Math.floor(y);
  const fy = ease(y - yi);
  const row = (r) => {
    const px = x + hash(r, 7, s) * 97;
    const xi = Math.floor(px);
    const a = hash(xi, r, s);
    return a + (hash(xi + 1, r, s) - a) * ease(px - xi);
  };
  const a = row(yi);
  return (a + (row(yi + 1) - a) * fy) * 2 - 1;
}

const rgb = (h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255) ** 2.2);

// bands: [height, colour] from top to bottom.
// shapes: [centre x, centre y, half width, half height, colour, strength, tilt],
// soft clouds, hills and glints laid over the bands, in order.
const panels = {
  sky: {
    seed: 11,
    bands: [[0, "#8fc0ea"], [0.28, "#aed4f2"], [0.5, "#d3e6f3"], [0.66, "#fbdcc6"], [0.8, "#f8cdb4"], [1, "#b9cfe6"]],
    shapes: [
      [0.2, 0.2, 0.42, 0.09, "#f4f8fb", 0.85, -0.05], [0.85, 0.1, 0.36, 0.1, "#6fabe0", 0.75, 0.04],
      [0.8, 0.4, 0.45, 0.08, "#fff0e4", 0.9, -0.04], [0.1, 0.5, 0.35, 0.07, "#8fbde4", 0.7, 0.03],
      [0.45, 0.72, 0.4, 0.05, "#ffe9d2", 0.8, 0.02], [0.15, 0.93, 0.5, 0.1, "#86aed6", 0.75, 0.05],
      [0.9, 0.9, 0.4, 0.07, "#a8c0e2", 0.7, -0.05],
    ],
  },
  meadow: {
    seed: 23,
    bands: [[0, "#b9dcee"], [0.25, "#dcedf0"], [0.4, "#c4e2cf"], [0.55, "#8fca92"], [0.8, "#a5d48a"], [1, "#7fbf78"]],
    shapes: [
      [0.75, 0.12, 0.42, 0.08, "#f6fafa", 0.9, 0.03], [0.1, 0.08, 0.3, 0.1, "#93c6e6", 0.7, -0.03],
      [0.15, 0.42, 0.45, 0.1, "#6fb39a", 0.8, 0.09], [0.95, 0.5, 0.42, 0.11, "#5fae7f", 0.75, -0.1],
      [0.4, 0.68, 0.5, 0.09, "#c5e59a", 0.85, -0.04], [0.85, 0.84, 0.45, 0.09, "#dcee9f", 0.8, 0.06],
      [0.1, 0.94, 0.42, 0.11, "#5eab6c", 0.75, 0.08],
    ],
  },
  dusk: {
    seed: 37,
    bands: [[0, "#a9a0d6"], [0.3, "#c9b6e2"], [0.52, "#efc3d3"], [0.66, "#f6cfd0"], [0.8, "#bfa3cf"], [1, "#8f88c2"]],
    shapes: [
      [0.8, 0.13, 0.45, 0.09, "#8d88cb", 0.8, -0.05], [0.2, 0.26, 0.4, 0.07, "#ecd2ec", 0.85, 0.04],
      [0.7, 0.47, 0.42, 0.06, "#fbdcd9", 0.9, 0.02], [0.08, 0.57, 0.36, 0.06, "#e59fbb", 0.75, -0.04],
      [0.95, 0.72, 0.42, 0.08, "#a98cc6", 0.75, -0.07], [0.3, 0.84, 0.5, 0.08, "#8279ba", 0.7, 0.05],
      [0.75, 0.95, 0.35, 0.05, "#d3a9cf", 0.75, 0.02],
    ],
  },
  sea: {
    seed: 53,
    bands: [[0, "#dcefec"], [0.22, "#bfe3e0"], [0.34, "#5fb9ba"], [0.52, "#4aa9ae"], [0.68, "#93d0c8"], [0.78, "#f3e8cf"], [1, "#ead7b2"]],
    shapes: [
      [0.25, 0.09, 0.42, 0.07, "#fbf7ea", 0.85, 0.03], [0.85, 0.37, 0.45, 0.06, "#2f959f", 0.75, 0.02],
      [0.15, 0.46, 0.38, 0.05, "#86cfca", 0.85, -0.03], [0.6, 0.58, 0.45, 0.04, "#378f9b", 0.6, 0.02],
      [0.3, 0.71, 0.5, 0.035, "#f8fbf4", 0.9, -0.03], [0.95, 0.76, 0.35, 0.04, "#c0e4da", 0.85, 0.05],
      [0.75, 0.93, 0.45, 0.07, "#fbf1dc", 0.85, -0.03], [0.05, 0.95, 0.3, 0.07, "#d9c094", 0.65, 0.05],
    ],
  },
  dawn: {
    seed: 71,
    bands: [[0, "#fbdcae"], [0.3, "#fcc994"], [0.5, "#f9b183"], [0.62, "#fcd9a8"], [0.78, "#f0a583"], [1, "#e39a80"]],
    shapes: [
      [0.15, 0.13, 0.42, 0.08, "#fff1d4", 0.9, -0.04], [0.9, 0.2, 0.42, 0.08, "#f6ab80", 0.75, 0.05],
      [0.3, 0.4, 0.42, 0.06, "#f29a78", 0.7, 0.03], [0.72, 0.56, 0.42, 0.06, "#fff0c4", 0.9, -0.02],
      [0.08, 0.74, 0.4, 0.08, "#dd8a77", 0.7, 0.07], [0.9, 0.86, 0.45, 0.08, "#d9857a", 0.7, -0.06],
      [0.45, 0.93, 0.4, 0.05, "#fbc79c", 0.8, 0.02],
    ],
  },
};

async function paint(name) {
  const { seed: s, bands, shapes } = panels[name];
  const stops = bands.map(([y, c]) => [y, rgb(c)]);
  const blobs = shapes.map((b) => [...b.slice(0, 4), rgb(b[4]), b[5], b[6]]);
  const out = Buffer.alloc(W * H * 3);
  const c = [0, 0, 0];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const u = i / W;
      const v = j / H;
      // The whole hand moves a little up and down across the canvas.
      const y = v + noise(u * 2.1, v * 2.2, s) * 0.05;
      // Strokes at four widths of brush.
      const wide = noise(u * 1.5, y * 15, s + 1);
      const mid = noise(u * 2.2, y * 42, s + 2);
      const thin = noise(u * 3.1, y * 110, s + 3);
      const hair = noise(u * 4.5, y * 260, s + 4);
      const drag = wide * 0.62 + mid * 0.28 + thin * 0.1;

      const p = Math.min(1, Math.max(0, y + drag * 0.07));
      let k = 0;
      while (k < stops.length - 2 && p > stops[k + 1][0]) k++;
      const t = smooth(stops[k][0], stops[k + 1][0], p);
      for (let n = 0; n < 3; n++) c[n] = stops[k][1][n] + (stops[k + 1][1][n] - stops[k][1][n]) * t;

      for (const [cx, cy, rx, ry, col, strength, tilt] of blobs) {
        const dx = (u - cx) / rx;
        const dy = (y - cy - (u - cx) * tilt) / ry;
        const d = Math.sqrt(dx * dx + dy * dy) + drag * 0.45;
        const a = strength * (1 - smooth(0.25, 1.4, d));
        if (a > 0) for (let n = 0; n < 3; n++) c[n] += (col[n] - c[n]) * a;
      }

      // Bristle marks, stronger in some places than others.
      const press = 0.6 + 0.4 * noise(u * 2.6, v * 5, s + 5);
      const light = 1 + (mid * 0.035 + thin * 0.03 + hair * 0.016) * press;
      const grain = (hash(i, j, s + 9) + hash(i, j, s + 10) - 1) * 9;
      const o = (j * W + i) * 3;
      for (let n = 0; n < 3; n++) {
        const e = Math.min(1, Math.max(0, c[n] * light)) ** (1 / 2.2) * 255 + grain;
        out[o + n] = Math.min(255, Math.max(0, Math.round(e)));
      }
    }
  }
  const image = sharp(out, { raw: { width: W, height: H, channels: 3 } });
  for (let quality = 94; quality >= 60; quality -= 2) {
    const file = await image.clone().webp({ quality, effort: 4 }).toBuffer();
    if (file.length > LIMIT) continue;
    await writeFile(`${OUT}${name}.webp`, file);
    // The smaller copy, for narrow screens.
    await sharp(file).resize(900).webp({ quality: 82 }).toFile(`${OUT}${name}-900.webp`);
    console.log(name, file.length, `quality ${quality}`);
    return;
  }
  throw new Error(`${name} does not fit in ${LIMIT} bytes`);
}

const wanted = process.argv.slice(2);
for (const name of wanted.length ? wanted : Object.keys(panels)) await paint(name);
