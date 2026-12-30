import { afterAll, beforeAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The folders a test file makes with `folder()`, kept in memory: the calls the app's stores make, answered as the disk would. All else goes to the disk. */
export function memoryDisk() {
  const top = path.join(os.tmpdir(), `mates-memory-${process.pid}-`), all = new Map(), open = new Map(), real = {}; // path -> its text or bytes, or null for a folder
  let made = 0, fds = 1_000_000;
  const no = (code, at) => Object.assign(new Error(`${code}: ${at}`), { code, path: at });
  const inside = (at) => [...all.keys()].filter((p) => p.startsWith(`${at}/`));
  const got = (at) => { if (!all.has(at)) throw no("ENOENT", at); return all.get(at); };
  const room = (at) => { const up = path.dirname(at); if (at.slice(top.length).includes("/") && got(up) !== null) throw no("ENOTDIR", at); };
  const text = (at) => { const it = got(at); if (it === null) throw no("EISDIR", at); return it; };
  const put = (at, data) => { room(at); if (all.get(at) === null) throw no("EISDIR", at); all.set(at, data); };
  const calls = {
    existsSync: (at) => all.has(at),
    mkdirSync(at, { recursive } = {}) {
      if (all.has(at)) { if (recursive && all.get(at) === null) return; throw no("EEXIST", at); }
      if (recursive && at.slice(top.length).includes("/")) calls.mkdirSync(path.dirname(at), { recursive });
      room(at); all.set(at, null);
    },
    openSync(at, how) { if (how !== "w") throw new Error(`memoryDisk: open "${how}"`); put(at, ""); open.set(++fds, at); return fds; },
    writeFileSync: (at, data) => put(at, typeof data === "string" ? data : Buffer.from(data)),
    readFileSync(at, how) { const it = text(at), as = how?.encoding ?? how; return typeof as === "string" ? it.toString(as) : Buffer.from(it); },
    readdirSync(at, how) { if (how) throw new Error("memoryDisk: readdir with options"); if (got(at) !== null) throw no("ENOTDIR", at); return inside(at).map((p) => p.slice(at.length + 1)).filter((n) => !n.includes("/")).sort(); },
    renameSync(from, to) {
      const it = got(from); room(to);
      if (all.has(to)) { if (it !== null && all.get(to) === null) throw no("EISDIR", to); if (it === null && all.get(to) !== null) throw no("ENOTDIR", to); if (inside(to).length) throw no("ENOTEMPTY", to); }
      for (const p of [from, ...inside(from)]) { all.set(to + p.slice(from.length), all.get(p)); all.delete(p); }
    },
    rmSync(at, { recursive, force } = {}) { if (!all.has(at)) { if (force) return; throw no("ENOENT", at); } if (all.get(at) === null && !recursive) throw no("EISDIR", at); for (const p of [at, ...inside(at)]) all.delete(p); },
    rmdirSync(at) { if (got(at) !== null) throw no("ENOTDIR", at); if (inside(at).length) throw no("ENOTEMPTY", at); all.delete(at); },
    cpSync(from, to) { got(from); for (const p of [from, ...inside(from)]) all.set(to + p.slice(from.length), all.get(p)); },
  };
  const others = ["statSync", "lstatSync", "copyFileSync", "appendFileSync", "unlinkSync", "realpathSync", "createWriteStream", "createReadStream"];
  beforeAll(() => {
    for (const name of [...Object.keys(calls), ...others]) {
      const was = (real[name] = fs[name]), mine = calls[name] ?? (() => { throw new Error(`memoryDisk has no ${name}`); });
      fs[name] = (at, ...more) => {
        if (open.has(at)) return mine(open.get(at), ...more);
        return typeof at === "string" && at.startsWith(top) ? mine(path.normalize(at), ...more) : was(at, ...more);
      };
    }
    for (const [name, mine] of [["closeSync", (fd) => open.delete(fd)], ["fsyncSync", () => {}]]) { const was = (real[name] = fs[name]); fs[name] = (fd) => (open.has(fd) ? mine(fd) : was(fd)); }
  });
  afterAll(() => { Object.assign(fs, real); });
  return { folder() { const at = `${top}${++made}`; all.set(at, null); return at; } };
}
