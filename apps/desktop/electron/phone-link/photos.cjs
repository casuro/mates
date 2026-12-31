// Photos a phone sends to a mate on this Mac. They wait in memory until the message they belong to, and are then put in the mate's own folder, where its
// read_file finds them; the message says where. The phone names nothing: a name is made here, and what is no JPEG by its own bytes is refused.

const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { inside } = require("../files.cjs");

const FOLDER = "Photos", KEEP = 2 * 60_000, SIDE = 4096, FULL = 500_000_000; // FULL: as files.cjs has it for the mate's folder
const NAME = /^iphone-\d{8}-[0-9a-f]{12}\.jpg$/, KEY = /^[\w-]{8,64}$/, BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** { width, height } of a whole JPEG, read from its own segments, or null. */
function jpegSize(b) {
  if (b.length < 20 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return null;
  for (let at = 2; at + 9 < b.length;) {
    if (b[at] !== 0xff) return null;
    const mark = b[at + 1], long = b.readUInt16BE(at + 2);
    if (mark === 0xff) { at++; continue; }
    if (mark === 0xda || mark === 0xd9 || long < 2) return null; // the picture begins, and nothing said how large it is
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return { height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) };
    at += 2 + long;
  }
  return null;
}
const isPhoto = (b) => { const s = jpegSize(b); return Boolean(s && s.width && s.height && s.width <= SIDE && s.height <= SIDE); };

/** The bytes of what a phone sent, or null: not Base64, too large, or no photo. */
function readPhoto(data, most) {
  if (typeof data !== "string" || !data || data.length > Math.ceil(most / 3) * 4 || data.length % 4 || !BASE64.test(data)) return null;
  const bytes = Buffer.from(data, "base64");
  return bytes.length <= most && isPhoto(bytes) ? bytes : null;
}

/** What one phone has sent ahead of its message: so many at most, the oldest makes room, and each goes by itself after a while. */
function createTray(most, keep = KEEP) {
  const held = new Map(); // key -> { bytes, timer }
  const drop = (key) => { clearTimeout(held.get(key)?.timer); held.delete(key); };
  return {
    put(key, bytes) {
      drop(key);
      while (held.size >= most) drop(held.keys().next().value);
      const timer = setTimeout(() => held.delete(key), keep);
      timer.unref?.();
      held.set(key, { bytes, timer });
    },
    /** All of these, which are not held any more, or null when one is not there. */
    take(keys) { const all = keys.map((k) => held.get(k)?.bytes); if (all.some((b) => !b)) return null; keys.forEach(drop); return all; },
    clear() { for (const key of [...held.keys()]) drop(key); },
    size: () => held.size,
  };
}

function weight(dir) {
  let sum = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); sum += e.isDirectory() ? weight(p) : fs.lstatSync(p, { throwIfNoEntry: false })?.size || 0; }
  return sum;
}
const drop = (root, names) => { for (const name of names) try { fs.rmSync(inside(root, name), { force: true }); } catch { /* it is not there */ } };
/** Writes them into the mate's folder: all, or none. The names as the mate has them, or null when its folder is full. */
function save(root, photos, now = Date.now(), full = FULL) {
  if (weight(root) + photos.reduce((sum, b) => sum + b.length, 0) > full) return null;
  const day = new Date(now).toISOString().slice(0, 10).replaceAll("-", ""), names = [];
  try {
    for (const bytes of photos) {
      const name = `${FOLDER}/iphone-${day}-${randomBytes(6).toString("hex")}.jpg`, file = inside(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      names.push(name);
      fs.writeFileSync(file, bytes, { flag: "wx" });
    }
  } catch (e) { drop(root, names); throw e; }
  return names;
}
/** One of those, by its name alone, or null: gone, or not a photo any more. */
function load(root, name, most) {
  if (typeof name !== "string" || !NAME.test(name)) return null;
  try {
    const file = inside(root, `${FOLDER}/${name}`), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > most) return null;
    const bytes = fs.readFileSync(file);
    return isPhoto(bytes) ? bytes : null;
  } catch { return null; }
}

module.exports = { KEY, createTray, drop, jpegSize, load, readPhoto, save };
