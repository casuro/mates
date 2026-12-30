// The pictures of avatars.cjs: what kind of file it is, and one from ChatGPT made as every kept one is: square, cut out, the figure on the bottom
// edge and of the size of our animals. Only `normalize` needs Electron, whose own decoder is used in place of a library.

const { AVATAR_SIZE: SIZE } = require("./avatar-style.cjs");

const FILL = 0.62; // of the square, as in src/faces.ts
const LEAST = 256, WORK = 1024, CLEAR = 16; // pixels a side at least; the size it is worked on; below this alpha there is nothing
const SPECKS = 3; // solid pixels a row or column needs to be of the figure

/** "png", "jpg", "webp" or null, by what is in it. */
function kindOf(bytes) {
  const at = (from, to) => Buffer.from(bytes.subarray(from, to)).toString("latin1");
  if (at(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (at(0, 3) === "\xff\xd8\xff") return "jpg";
  return at(0, 4) === "RIFF" && at(8, 12) === "WEBP" ? "webp" : null;
}

/** Where the figure is in 4-byte pixels with alpha last, and how much of them it covers; throws where nothing is cut out, or nothing is there. */
function figure(pixels, width, height) {
  const rows = new Uint32Array(height), cols = new Uint32Array(width);
  let solid = 0;
  for (let y = 0, i = 3; y < height; y++) for (let x = 0; x < width; x++, i += 4) if (pixels[i] >= CLEAR) { solid++; rows[y]++; cols[x]++; }
  const within = (list) => [list.findIndex((n) => n >= SPECKS), list.findLastIndex((n) => n >= SPECKS)];
  const [top, bottom] = within(rows), [left, right] = within(cols), all = width * height;
  if (solid < all * 0.02 || top < 0 || left < 0) throw new Error("The picture came out empty. Try again.");
  if (solid > all * 0.9) throw new Error("The picture came with a background. Try again.");
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1, solid };
}
/** The size and place of a figure in the square: it covers FILL of it, as far as it fits. */
function place({ width, height, solid }, size = SIZE) {
  const scale = Math.min(Math.sqrt((FILL * size * size) / solid), size / width, size / height);
  const w = Math.max(1, Math.min(size, Math.round(width * scale))), h = Math.max(1, Math.min(size, Math.round(height * scale)));
  return { width: w, height: h, x: Math.floor((size - w) / 2), y: size - h };
}

/** A PNG as it is kept, from the bytes of a picture. */
function normalize(nativeImage, bytes) {
  if (!["png", "jpg"].includes(kindOf(bytes))) throw new Error("The picture could not be read. Try again.");
  let image = nativeImage.createFromBuffer(Buffer.from(bytes));
  const was = image.getSize();
  if (image.isEmpty() || Math.min(was.width, was.height) < LEAST) throw new Error("The picture could not be read. Try again.");
  if (Math.max(was.width, was.height) > WORK) image = image.resize({ ...(was.width >= was.height ? { width: WORK } : { height: WORK }), quality: "best" });
  const { width, height } = image.getSize(), found = figure(image.toBitmap(), width, height), to = place(found);
  const small = image.crop({ x: found.x, y: found.y, width: found.width, height: found.height }).resize({ width: to.width, height: to.height, quality: "best" }).toBitmap();
  const out = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < to.height; y++) small.copy(out, ((to.y + y) * SIZE + to.x) * 4, y * to.width * 4, (y + 1) * to.width * 4);
  return nativeImage.createFromBitmap(out, { width: SIZE, height: SIZE }).toPNG();
}

module.exports = { kindOf, figure, place, normalize };
