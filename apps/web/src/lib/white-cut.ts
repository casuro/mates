// Removes the white a character's clips and portraits sit on, from RGBA
// pixels: the web does it to each frame of a canvas that asks to be cut out
// (components/mates/clip-mascot.tsx), the phone to its portraits once, when
// they are baked (apps/mobile/scripts/bake-mascots.ts). Pure, with no imports.
//
// A fill from the edges through near-white, so the cream of a belly, a hat
// and the laptop, which is paler than CUT_HARD only in highlights and never
// touches an edge through white, is kept. One ring of pixels around what was
// removed is then faded by how white it is, and has the white taken back out
// of its colour, so fur ends in a soft edge rather than a pale fringe.

const CUT_HARD = 240;
const CUT_SOFT = 200;
const scratchBySize = new Map<number, { seen: Uint8Array; stack: Int32Array }>();

/** Cuts the white out of `d` (RGBA, `w` by `h`) in place. */
export function cutWhite(d: Uint8ClampedArray | Uint8Array, w: number, h: number): void {
  const n = w * h;
  let scratch = scratchBySize.get(n);
  if (!scratch) scratchBySize.set(n, (scratch = { seen: new Uint8Array(n), stack: new Int32Array(n) }));
  const { seen, stack } = scratch;
  seen.fill(0);
  let top = 0;
  const white = (p: number) => Math.min(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
  const visit = (p: number) => {
    if (seen[p] || white(p) < CUT_HARD) return;
    seen[p] = 1;
    stack[top++] = p;
  };
  for (let x = 0; x < w; x++) {
    visit(x);
    visit(n - w + x);
  }
  for (let y = 0; y < h; y++) {
    visit(y * w);
    visit(y * w + w - 1);
  }
  while (top > 0) {
    const p = stack[--top];
    d[p * 4 + 3] = 0;
    const x = p % w;
    if (x > 0) visit(p - 1);
    if (x < w - 1) visit(p + 1);
    if (p >= w) visit(p - w);
    if (p < n - w) visit(p + w);
  }
  // The ring: kept pixels that touch a removed one.
  for (let p = 0; p < n; p++) {
    if (seen[p]) continue;
    const x = p % w;
    const edge =
      (x > 0 && seen[p - 1]) || (x < w - 1 && seen[p + 1]) || (p >= w && seen[p - w]) || (p < n - w && seen[p + w]);
    if (!edge) continue;
    const a = Math.min(1, (255 - white(p)) / (255 - CUT_SOFT));
    if (a >= 1) continue;
    const i = p * 4;
    if (a <= 0.02) {
      d[i + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, (d[i + c] - 255 * (1 - a)) / a));
    d[i + 3] = Math.round(a * 255);
  }
}
