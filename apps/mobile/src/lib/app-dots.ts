// The halftone behind an app being built: Kokonut UI's Dot Field (MIT), as
// the web carries it (apps/web/src/components/kokonutui/dot-field.tsx), with
// the parts a pointer drives left out. The web draws the drift afresh thirty
// times a second; the phone works out a few moments of it once and fades
// between them (components/app-window.tsx), so no frame costs a redraw.
// Pure geometry: SVG paths, one per dot size.

/** The box the dots are laid out in; the drawing scales it to the window. */
export const FIELD = { width: 348, height: 182.7 } as const;

const SPACING = 12;
// Width of a light or dark patch, and how far apart two moments are in the noise.
const NOISE_SCALE = 240;
const MOMENT_STEP = 0.35;
const MOMENTS = 4;
// Dot sizes are snapped to this many steps; each step is one path.
const BUCKETS = 10;

/** Seeded 3D gradient noise (Ken Perlin's improved noise), about -1 to 1. */
function createNoise(seed: number) {
  const p = Array.from({ length: 256 }, (_, i) => i);
  let state = seed;
  for (let i = 255; i > 0; i--) {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    const j = Math.floor((state / 4_294_967_296) * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = Array.from({ length: 512 }, (_, i) => p[i & 255]);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const grad = (hash: number, x: number, y: number, z: number) => {
    const h = hash & 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  };
  return (x: number, y: number, z: number) => {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const Z = Math.floor(z) & 255;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const fz = z - Math.floor(z);
    const u = fade(fx);
    const v = fade(fy);
    const A = perm[X] + Y;
    const B = perm[X + 1] + Y;
    // One face of the cell, at the given depth.
    const face = (dz: number) =>
      lerp(
        lerp(grad(perm[perm[A] + Z + dz], fx, fy, fz - dz), grad(perm[perm[B] + Z + dz], fx - 1, fy, fz - dz), u),
        lerp(grad(perm[perm[A + 1] + Z + dz], fx, fy - 1, fz - dz), grad(perm[perm[B + 1] + Z + dz], fx - 1, fy - 1, fz - dz), u),
        v,
      );
    return lerp(face(0), face(1), fade(fz));
  };
}

/** Dots of one size: their path, and how solid they are. */
export interface DotPath {
  d: string;
  opacity: number;
}

function moment(noise: ReturnType<typeof createNoise>, z: number): DotPath[] {
  const cols = Math.ceil(FIELD.width / SPACING) + 1;
  const rows = Math.ceil(FIELD.height / SPACING) + 1;
  const left = (FIELD.width - (cols - 1) * SPACING) / 2;
  const top = (FIELD.height - (rows - 1) * SPACING) / 2;
  const paths: string[] = Array.from({ length: BUCKETS }, () => "");
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = left + i * SPACING;
      const y = top + j * SPACING;
      const nx = x / NOISE_SCALE;
      const ny = y / NOISE_SCALE;
      const n = noise(nx, ny, z) * 0.75 + noise(nx * 2.1 + 9.3, ny * 2.1 + 3.7, z * 1.3) * 0.25;
      const tone = Math.min(1, Math.max(0, 0.5 + n * 1.1));
      const bucket = Math.round((0.12 + 0.6 * tone) * (BUCKETS - 1));
      const r = +((SPACING * 0.42 * bucket) / (BUCKETS - 1)).toFixed(2);
      paths[bucket] += `M${+(x - r).toFixed(2)} ${+y.toFixed(2)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    }
  }
  // Larger dots are a touch more opaque, which deepens the tone range.
  return paths.flatMap((d, b) => (d ? [{ d, opacity: 0.2 + (0.32 * b) / (BUCKETS - 1) }] : []));
}

let made: DotPath[][] | null = null;

/** The field at a few moments of its drift, worked out the first time one is drawn. */
export function dotMoments(): DotPath[][] {
  if (!made) {
    const noise = createNoise(7);
    made = Array.from({ length: MOMENTS }, (_, i) => moment(noise, i * MOMENT_STEP));
  }
  return made;
}
