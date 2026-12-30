// Generates Casuro's paper scans: large, non-repeating grey images of paper
// stock, drawn from noise, for the blueprint kit's blended textures. Each is
// mid-grey on average (128), so under hard-light it leaves a colour's tone
// where it is and only moves it lighter and darker with the paper, and under
// lighten only its light specks and fibres show on a dark surface.
//
// Usage, from apps/web: bun scripts/make-papers.mjs public/textures/paper
import sharp from "sharp";

const W = 2400;
const H = 1600;
const out = process.argv[2];

// A seeded random, so each paper comes out the same every run.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Value noise on a lattice, smoothly interpolated; fbm sums octaves.
function valueNoise(seed, cellX, cellY) {
  const r = rng(seed);
  const gw = Math.ceil(W / cellX) + 2;
  const gh = Math.ceil(H / cellY) + 2;
  const g = new Float32Array(gw * gh).map(() => r() * 2 - 1);
  const fade = (t) => t * t * (3 - 2 * t);
  return (x, y) => {
    const fx = x / cellX;
    const fy = y / cellY;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = fade(fx - ix);
    const ty = fade(fy - iy);
    const a = g[iy * gw + ix];
    const b = g[iy * gw + ix + 1];
    const c = g[(iy + 1) * gw + ix];
    const d = g[(iy + 1) * gw + ix + 1];
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
}

function fbm(seed, cellX, cellY, octaves) {
  const layers = Array.from({ length: octaves }, (_, i) => valueNoise(seed + i * 101, cellX / 2 ** i, cellY / 2 ** i));
  return (x, y) => {
    let v = 0;
    let amp = 1;
    let norm = 0;
    for (const n of layers) {
      v += n(x, y) * amp;
      norm += amp;
      amp *= 0.5;
    }
    return v / norm;
  };
}

// A gaussian-ish sample from the sum of uniforms.
const gauss = (r) => (r() + r() + r() + r() - 2) * 0.866;

function paper(p) {
  const r = rng(p.seed);
  const img = new Float32Array(W * H).fill(128);
  const mottle = fbm(p.seed + 1, p.mottleCell, p.mottleCell, 4);
  const band = valueNoise(p.seed + 2, p.bandCell, H * 4);
  const fine = fbm(p.seed + 3, 6, 6, 2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      img[i] +=
        mottle(x, y) * p.mottle +
        band(x, y) * p.band +
        fine(x, y) * p.tooth +
        gauss(r) * p.grain;
    }
  }
  // A soft disc, added at a point with a falloff past its radius.
  const stamp = (cx, cy, rad, amount) => {
    const reach = Math.ceil(rad + 1.5);
    for (let y = Math.max(0, Math.floor(cy - reach)); y <= Math.min(H - 1, cy + reach); y++) {
      for (let x = Math.max(0, Math.floor(cx - reach)); x <= Math.min(W - 1, cx + reach); x++) {
        const d = Math.hypot(x - cx, y - cy);
        const k = d <= rad ? 1 : Math.max(0, 1 - (d - rad) / 1.2);
        if (k > 0) img[y * W + x] += amount * k;
      }
    }
  };
  // Specks: mostly tiny, a few larger (a power law), mostly light, some dark.
  for (let n = 0; n < p.specks; n++) {
    const rad = 0.35 + Math.pow(r(), 4) * p.speckMax;
    const light = r() > p.darkShare;
    stamp(r() * W, r() * H, rad, (light ? 1 : -0.6) * (20 + r() * 40));
  }
  // Fibres: short curved strands, stamped along a wandering path.
  for (let n = 0; n < p.fibres; n++) {
    let x = r() * W;
    let y = r() * H;
    let a = r() * Math.PI * 2;
    const len = p.fibreMin + r() * (p.fibreMax - p.fibreMin);
    const amount = (r() > 0.2 ? 1 : -0.6) * (16 + r() * 30);
    // A gentle bend, not a loop: fibres lie nearly straight.
    const curl = (r() - 0.5) * 0.035;
    for (let s = 0; s < len; s += 0.7) {
      stamp(x, y, 0.4, amount * 0.55);
      a += curl + (r() - 0.5) * 0.04;
      x += Math.cos(a) * 0.7;
      y += Math.sin(a) * 0.7;
    }
  }
  // Back to an average of 128, so a blend leaves the colour's tone alone.
  let sum = 0;
  for (const v of img) sum += v;
  const shift = 128 - sum / img.length;
  const px = Buffer.alloc(W * H);
  for (let i = 0; i < img.length; i++) px[i] = Math.max(0, Math.min(255, Math.round(img[i] + shift)));
  return px;
}

// The stocks. mottle/band/tooth/grain are amounts in grey levels.
const PAPERS = [
  // Dust: the scanned grey of a film or a sheet of card, dust and fibres on a quiet ground with faint vertical banding.
  { name: "dust", seed: 11, mottleCell: 700, mottle: 6, bandCell: 90, band: 5, tooth: 3, grain: 7, specks: 5200, speckMax: 2.4, darkShare: 0.15, fibres: 900, fibreMin: 5, fibreMax: 22 },
  // Clay: fired-clay card, uneven in tone at large scale, specks throughout.
  { name: "clay", seed: 23, mottleCell: 420, mottle: 16, bandCell: 140, band: 4, tooth: 5, grain: 8, specks: 3800, speckMax: 2.0, darkShare: 0.3, fibres: 380, fibreMin: 4, fibreMax: 14 },
  // Newsprint: a dense even tooth, tiny specks, little else.
  { name: "newsprint", seed: 37, mottleCell: 900, mottle: 4, bandCell: 160, band: 1.5, tooth: 9, grain: 11, specks: 9000, speckMax: 0.9, darkShare: 0.45, fibres: 120, fibreMin: 3, fibreMax: 8 },
  // Kraft: long fibres all through, a coarse tooth.
  { name: "kraft", seed: 41, mottleCell: 520, mottle: 9, bandCell: 200, band: 3, tooth: 7, grain: 8, specks: 1600, speckMax: 1.4, darkShare: 0.5, fibres: 3200, fibreMin: 12, fibreMax: 46 },
  // Vellum: smooth and cloudy, almost nothing on it.
  { name: "vellum", seed: 53, mottleCell: 360, mottle: 12, bandCell: 300, band: 2, tooth: 2, grain: 4, specks: 500, speckMax: 1.2, darkShare: 0.3, fibres: 60, fibreMin: 6, fibreMax: 18 },
  // Cardstock: fine grain, scattered larger flecks, a faint grain direction.
  { name: "cardstock", seed: 67, mottleCell: 800, mottle: 5, bandCell: 120, band: 2.5, tooth: 4, grain: 6, specks: 2600, speckMax: 2.4, darkShare: 0.2, fibres: 500, fibreMin: 6, fibreMax: 20 },
];

for (const p of PAPERS) {
  const px = paper(p);
  const file = `${out}/${p.name}.webp`;
  const info = await sharp(px, { raw: { width: W, height: H, channels: 1 } }).webp({ quality: 82 }).toFile(file);
  process.stdout.write(`${p.name} ${Math.round(info.size / 1024)} KB\n`);
}
