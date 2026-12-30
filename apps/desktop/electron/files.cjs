// A mate's file tools. They reach its own files/ folder and nothing else on the computer: a path that
// leads out of it, by "..", by being absolute or through a link, is refused. So is anything but a plain
// document: a script, or a settings file some program reads by itself, would act when its owner opens
// the folder.

const fs = require("node:fs");
const path = require("node:path");

const PICTURES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const WRITTEN = [".txt", ".md", ".csv", ".json", ".ics"];
// Html can be read as text; it is not written, since opening it would run what is in it.
const KNOWN = [...WRITTEN, ".html", ".pdf", ".docx", ".xlsx", ".pptx", ...Object.keys(PICTURES)];
const MAX_TEXT = 200_000, MAX_PICTURE = 5_000_000, MAX_FOLDER = 500_000_000, MAX_DEPTH = 6;

function inside(root, name) {
  const real = fs.realpathSync(root), file = path.resolve(real, String(name || ""));
  const within = (p) => p === real || p.startsWith(real + path.sep);
  if (!within(file)) throw new Error("That is outside your files folder.");
  const parts = path.relative(real, file).split(path.sep);
  if (parts.some((p) => p.startsWith("."))) throw new Error("A name cannot start with a dot.");
  if (parts.length > MAX_DEPTH) throw new Error("That is too many folders deep.");
  // The nearest part that exists must really be in the folder, whatever links are on the way.
  let up = file;
  while (!fs.existsSync(up)) {
    if (fs.lstatSync(up, { throwIfNoEntry: false })) throw new Error("That is a link that leads nowhere.");
    up = path.dirname(up);
  }
  if (!within(fs.realpathSync(up))) throw new Error("That is outside your files folder.");
  return file;
}
const kind = (file) => path.extname(file).toLowerCase();

function list(root) {
  const out = [];
  const walk = (dir, depth) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || out.length >= 500) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < MAX_DEPTH) walk(p, depth + 1);
      else if (e.isFile() && KNOWN.includes(kind(p))) out.push(`${path.relative(root, p)} (${fs.statSync(p).size} bytes)`);
    }
  };
  walk(root, 0);
  return out;
}

/** Everything in the folder, its owner's files and hidden ones too. */
function size(dir) {
  let sum = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    sum += e.isDirectory() ? size(p) : fs.lstatSync(p, { throwIfNoEntry: false })?.size || 0;
  }
  return sum;
}

/** The start of a file, so a very large one is never read whole. */
function head(file, max) {
  const fd = fs.openSync(file, "r");
  try { const buf = Buffer.alloc(Math.min(max, fs.fstatSync(fd).size)); return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)); } finally { fs.closeSync(fd); }
}

function read(root, name) {
  const file = inside(root, name), stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`There is no file named ${name}.`);
  if (!KNOWN.includes(kind(file))) throw new Error("That kind of file cannot be opened here.");
  const picture = PICTURES[kind(file)];
  if (picture) {
    if (stat.size > MAX_PICTURE) throw new Error("That picture is too big to open.");
    return { type: "image", mimeType: picture, data: fs.readFileSync(file).toString("base64") };
  }
  const data = head(file, MAX_TEXT * 4); // the most bytes that many characters can take
  if (data.subarray(0, 4000).includes(0)) throw new Error("That is not a text file or a picture, so it cannot be read here.");
  const text = data.toString("utf8");
  return { type: "text", text: text.length > MAX_TEXT || stat.size > data.length ? `${text.slice(0, MAX_TEXT)}\n[cut here: the file is longer]` : text };
}

function write(root, name, text, limit = MAX_FOLDER) {
  const file = inside(root, name), data = String(text ?? "");
  if (file === fs.realpathSync(root)) throw new Error("Give the file a name.");
  const old = fs.statSync(file, { throwIfNoEntry: false });
  if (old?.isDirectory()) throw new Error("There is a folder with that name.");
  if (!WRITTEN.includes(kind(file))) throw new Error(`The name must end in one of ${WRITTEN.join(", ")}.`);
  if (size(root) - (old?.size || 0) + Buffer.byteLength(data) > limit) throw new Error("Your folder is full. Ask your owner to take something out of it.");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return path.relative(fs.realpathSync(root), file);
}

/** The file tools by name, in the folder `root`: what each answers, as MCP content. */
const TOOLS = {
  list_files: (root) => { const all = list(root); return [{ type: "text", text: all.length ? all.join("\n") : "Your folder is empty." }]; },
  read_file: (root, { name }) => [read(root, name)],
  write_file: (root, { name, text }) => [{ type: "text", text: `Saved ${write(root, name, text)}.` }],
};

module.exports = { inside, list, read, write, TOOLS };
