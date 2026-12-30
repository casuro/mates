// The builder's file tools, in one app's folder and nowhere else. What it may not touch: the app's history (.git), its
// values (.env*), what is installed or built (node_modules, .next), a link that leads anywhere, and, to write, Casuro's own files in
// it (`locked`, `forbidden`: they are what keeps a stranger out of a published app, and one that has other copies is not published).

const fs = require("node:fs");
const path = require("node:path");

const MAX_FILE = 1_000_000, MAX_READ = 60_000, MAX_LIST = 1000, MAX_FOUND = 100, MAX_LINE = 300;
const CLOSED = /^(\.git|\.env.*|node_modules|\.next)$/; // as the disk compares names: without capitals
const flat = (s) => s.normalize("NFKC").toLowerCase();
const isClosed = (part) => CLOSED.test(flat(part));

/** The path as this app writes it, or an Error that says why not. */
function clean(name) {
  const given = String(name ?? "").trim().replace(/^\.\//, "").replace(/\/+$/, ""), parts = given.split("/");
  if (!given || given.length > 400 || given.startsWith("/") || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\\]/.test(given) || parts.some((p) => !p || p === "." || p === "..")) throw new Error("Give a path inside the project, such as src/app/page.tsx.");
  if (parts.some(isClosed)) throw new Error(`${given} is not yours to open: .git, .env files, node_modules and .next are kept by the app.`);
  return given;
}

/** Where it is on the disk. Every folder on the way, and the file itself, must be what it says it is and not a link. */
function at(root, name) {
  let place = fs.realpathSync(root);
  for (const part of name.split("/")) {
    place = path.join(place, part);
    const is = fs.lstatSync(place, { throwIfNoEntry: false });
    if (!is) continue;
    if (is.isSymbolicLink()) throw new Error(`${name} is a link, which is not opened.`);
    if (!is.isFile() && !is.isDirectory()) throw new Error(`${name} is not a file.`);
  }
  return place;
}

/** Every file, as paths in the project, each folder in order. */
function walk(root) {
  const out = [];
  (function into(dir, under) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (isClosed(e.name) || e.name === ".DS_Store") continue;
      if (e.isDirectory()) into(path.join(dir, e.name), `${under}${e.name}/`);
      else if (e.isFile()) out.push(`${under}${e.name}`);
    }
  })(fs.realpathSync(root), "");
  return out;
}
const isUnder = (name, folder) => !folder || name === folder || name.startsWith(`${folder}/`);

/** The app's own code may swap a folder on the way for a link after `at` has looked, so what was opened must be what stands there when it is looked at again. */
function readText(root, name) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants, fd = fs.openSync(at(root, name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const is = fs.fstatSync(fd), there = fs.lstatSync(at(root, name));
    if (!is.isFile()) throw new Error(`${name} is not a file.`);
    if (is.ino !== there.ino || is.dev !== there.dev) throw new Error(`${name} changed while it was opened. Try again.`);
    if (is.size > MAX_FILE) throw new Error(`${name} is too large to open.`);
    const bytes = fs.readFileSync(fd);
    if (bytes.includes(0)) throw new Error(`${name} is not text.`);
    return bytes.toString("utf8");
  } finally { fs.closeSync(fd); }
}

/** For one app. `notes`: { name: text }, read as design-notes/<name>. `put(file, text)` and `drop(file)` change a file whose path was checked here: project.cjs does it contained, since that path may be another one a moment later. */
function createFiles({ root, put, drop, locked = [], forbidden = [], notes = {} }) {
  const mine = (name) => {
    const file = clean(name), low = flat(file);
    if (forbidden.some((f) => flat(f) === low)) throw new Error(`${file} must not exist: src/proxy.ts does that work.`);
    if (low.startsWith("src/casuro/") || low === "src/casuro" || locked.some((f) => flat(f) === low)) throw new Error(`${file} is part of what runs the app and stays as it is.`);
    if (low === "design-notes" || low.startsWith("design-notes/")) throw new Error("The design notes are only to read.");
    return file;
  };
  const text = (name) => { try { return readText(root, name); } catch (e) { throw e.code === "ENOENT" ? new Error(`There is no ${name}.`) : e; } };

  return {
    list(folder) {
      const under = folder && folder !== "." ? clean(folder) : "", all = under === "design-notes" ? Object.keys(notes).map((n) => `design-notes/${n}`) : walk(root).filter((n) => isUnder(n, under));
      if (!all.length) return `There is nothing in ${under || "the project"}.`;
      return [...all.slice(0, MAX_LIST), ...(all.length > MAX_LIST ? [`(and ${all.length - MAX_LIST} more: name a folder)`] : [])].join("\n");
    },
    read(name, { from = 1, lines = 2000 } = {}) {
      const file = clean(name), note = /^design-notes\/(.+)$/.exec(file)?.[1];
      if (note && !Object.hasOwn(notes, note)) throw new Error(`There is no ${file}.`);
      const whole = note ? notes[note] : text(file);
      const all = whole.split("\n"), start = Math.max(1, Math.floor(from)), part = all.slice(start - 1, start - 1 + Math.max(1, Math.floor(lines)));
      let said = part.join("\n"), upTo = start - 1 + part.length;
      if (said.length > MAX_READ) { said = said.slice(0, MAX_READ); upTo = start - 1 + said.split("\n").length; }
      return !part.length ? `${file} has ${all.length} lines.` : start > 1 || upTo < all.length ? `${said}\n\n(lines ${start} to ${upTo} of ${all.length})` : said;
    },
    /** The words as they are, not a pattern. */
    search(words, folder) {
      const wanted = String(words ?? "").toLowerCase(), under = folder && folder !== "." ? clean(folder) : "", out = [];
      if (!wanted.trim()) throw new Error("Say what to search for.");
      for (const name of walk(root)) {
        if (!isUnder(name, under) || name === "bun.lock" || name.startsWith("drizzle/meta/")) continue;
        let lines; try { lines = readText(root, name).split("\n"); } catch { continue; } // a picture, or gone
        for (const [i, l] of lines.entries()) if (l.toLowerCase().includes(wanted)) {
          out.push(`${name}:${i + 1}: ${l.trim().slice(0, MAX_LINE)}`);
          if (out.length >= MAX_FOUND) return `${out.join("\n")}\n(there may be more: search in a folder, or for more words)`;
        }
      }
      return out.join("\n") || "Nothing has that.";
    },
    async write(name, body) {
      const file = mine(name), said = String(body ?? "");
      if (Buffer.byteLength(said) > MAX_FILE) throw new Error("That is too much for one file.");
      const place = at(root, file);
      if (fs.lstatSync(place, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${file} is a folder.`);
      await put(file, said);
      return `Wrote ${file}.`;
    },
    async edit(name, old, next, all) {
      const file = mine(name), was = text(file), times = old ? was.split(old).length - 1 : 0;
      if (!old) throw new Error("Give the text to replace, exactly as it stands in the file.");
      if (!times) throw new Error(`${file} does not have that text. Read it again and copy it exactly.`);
      if (times > 1 && !all) throw new Error(`${file} has that text ${times} times. Give more of what is around it, or set all.`);
      await put(file, was.split(old).join(String(next ?? "")));
      return `Changed ${file}.`;
    },
    async delete(name) {
      const file = mine(name), place = at(root, file), is = fs.lstatSync(place, { throwIfNoEntry: false });
      if (!is) throw new Error(`There is no ${file}.`);
      if (!is.isFile()) throw new Error(`${file} is a folder. Delete its files one by one.`);
      await drop(file);
      return `Deleted ${file}.`;
    },
    walk: () => walk(root),
    /** A file for the prompt, or "" when it cannot be read. */
    peek(name, most) { try { return text(name).slice(0, most); } catch { return ""; } },
  };
}

module.exports = { createFiles };
