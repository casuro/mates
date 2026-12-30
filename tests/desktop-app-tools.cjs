// Stands in for the tools an app is built with on a Mac (electron/local-apps/kit.cjs and project.cjs), in the unit tests and in e2e: no download, git from
// Apple's command line tools, and a page of plain words served from its folder. The real kit has tests of its own (desktop-local-kit.test.mjs).

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const TOOLS = "/Library/Developer/CommandLineTools/usr", GIT = { git: `${TOOLS}/bin/git`, gitCore: `${TOOLS}/libexec/git-core` };
const has = () => fs.existsSync(GIT.git) && fs.existsSync("/usr/bin/sandbox-exec");

/** This computer's git behind `kit.hand`, the way the real kit runs it, without the container: what keeps an app in has tests of its own. */
const hand = (dir, command, args, { input = "", env }) => new Promise((resolve) => {
  const child = spawn(command, args, { cwd: dir, env: { PATH: `${TOOLS}/bin:${process.env.PATH}`, HOME: dir, LC_ALL: "C.UTF-8", GIT_CEILING_DIRECTORIES: path.dirname(dir), GIT_TEST_FSYNC: "0", ...env } });
  let out = "", log = "";
  child.stdout.setEncoding("utf8").on("data", (d) => { out += d; log += d; });
  child.stderr.setEncoding("utf8").on("data", (d) => { log += d; });
  child.on("error", (e) => resolve({ ok: false, code: -1, log: e.message, out })).on("close", (code) => resolve({ ok: code === 0, code, log: log.trim(), out }));
  child.stdin.on("error", () => {}).end(input);
});
/** `git`, with a first repository of the same files made once and copied: `init` itself has a test of its own (desktop-local-git.test.mjs). */
function copied(git) {
  const made = new Map(), root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-first-"));
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  return { ...git, async init(dir) {
    if (fs.existsSync(path.join(dir, ".git"))) return git.init(dir);
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory()).map((f) => path.join(f.parentPath, f.name)).toSorted();
    const key = JSON.stringify(files.map((f) => [path.relative(dir, f), fs.readFileSync(f, "utf8")]));
    if (!made.has(key)) made.set(key, (async () => { const to = path.join(root, String(made.size)); fs.cpSync(dir, to, { recursive: true }); await git.init(to); return path.join(to, ".git"); })());
    fs.cpSync(await made.get(key), path.join(dir, ".git"), { recursive: true });
    return git.head(dir);
  } };
}
const able = process.platform === "linux" || has(), gitKit = { hand };

/** `had`: whether the tools are there from the beginning. `slow`: how long half of the download takes. */
function standInKit({ had = () => true, slow = 0 } = {}) {
  let now = had() ? { is: "ready" } : { is: "none" };
  const heard = new Set(), is = (next) => { now = next; for (const cb of heard) cb(next); };
  return { able: true, size: 100, state: () => now, on(cb) { heard.add(cb); return () => heard.delete(cb); }, paths: () => GIT, is, cancel() {}, async remove() { is({ is: "none" }); }, async get() { is({ is: "downloading", done: 50, total: 100 }); await new Promise((r) => setTimeout(r, slow)); is({ is: "ready" }); } };
}

/** `picture`: what a look at an app answers. */
function standInProjects({ dir, git, picture = async () => null }) {
  const off = new Set(); // stopped by the person
  const folder = (id) => path.join(dir, id, "code"), there = (id) => fs.existsSync(path.join(folder(id), ".git/HEAD")), page = (id) => path.join(folder(id), "src/app/page.tsx");
  const heard = new Set(), servers = new Map(), at = new Map();
  const say = (id, p) => { at.set(id, p); for (const cb of heard) cb(id, p); };
  async function stop(id) { const s = servers.get(id); if (!s) return; servers.delete(id); s.closeAllConnections(); s.close(); say(id, { is: "off" }); }
  async function start(id) {
    if (!servers.has(id)) {
      const s = http.createServer((_q, a) => { a.setHeader("content-type", "text/html; charset=utf-8"); a.end(`<title>App</title><main>${fs.readFileSync(page(id), "utf8")}</main>`); });
      servers.set(id, s);
      await new Promise((r) => s.listen(0, "127.0.0.1", r));
      say(id, { is: "ready", url: `http://127.0.0.1:${s.address().port}` });
    }
    return { url: at.get(id).url };
  }
  return {
    folder, has: there, list: () => { try { return fs.readdirSync(dir).filter(there); } catch { return []; } },
    async create(id) { fs.mkdirSync(path.dirname(page(id)), { recursive: true }); fs.writeFileSync(path.join(folder(id), "package.json"), "{}\n"); fs.writeFileSync(page(id), "one\ntwo\nthree\n"); return { sha: await git.init(folder(id)) }; },
    async write(id, file, text) { const to = path.join(folder(id), file); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, text); },
    async drop(id, file) { fs.rmSync(path.join(folder(id), file)); },
    async fromBundle(id, file, commit) { return { sha: await git.clone(folder(id), file, commit) }; },
    ready: async () => {}, check: async () => ({ ok: true, log: "" }), cancel() {}, view() {}, log: () => "", look: picture,
    /** What its preview needs of the cloud: the word in a file of that name. */
    needsCloud: (id) => { try { return fs.readFileSync(path.join(folder(id), "needs"), "utf8"); } catch { return null; } },
    start: (id) => { off.delete(id); return start(id); }, async stop(id) { off.add(id); await stop(id); say(id, { is: "stopped" }); }, rest: stop, stopped: (id) => off.has(id), wake: (id) => void off.delete(id), usage: async (id) => (servers.has(id) ? { memory: 300e6, cpu: 4 } : null), async restart(id) { off.delete(id); await stop(id); await start(id); }, async stopAll() { for (const id of [...servers.keys()]) await stop(id); }, preview: (id) => at.get(id) ?? { is: "off" }, on(cb) { heard.add(cb); return () => heard.delete(cb); },
    async remove(id) { await stop(id); fs.rmSync(path.join(dir, id), { recursive: true, force: true }); },
  };
}

module.exports = { GIT, has, able, gitKit, copied, standInKit, standInProjects };
