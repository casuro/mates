// Runs beside Next in a preview's container (`node --import`), and is never part of the app. Linux is not told when a file is changed on the Mac's side of the
// folder, so this looks at the app's own files, which are few, and touches what changed from in here: then Next hears of it. It also brings
// what comes in from outside to Next, which answers on 127.0.0.1 only and so takes its pages for its own.

const fs = require("node:fs/promises"), net = require("node:net"), os = require("node:os"), path = require("node:path");

const EVERY = 500, CLOSED = new Set(["node_modules", ".next", ".git"]);

async function look(dir, seen = new Map()) {
  await Promise.all((await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => !CLOSED.has(e.name)).map(async (e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return look(file, seen);
    const is = e.isFile() && (await fs.stat(file).catch(() => null));
    if (is) seen.set(file, { is: `${is.mtimeMs} ${is.size}`, mode: is.mode });
  }));
  return seen;
}
/** Files new or changed since, and the folders of those that came or went. */
function changed(old, now) {
  const all = new Set();
  for (const [file, { is }] of now) if (old.get(file)?.is !== is) { all.add(file); if (!old.has(file)) all.add(path.dirname(file)); }
  for (const file of old.keys()) if (!now.has(file)) all.add(path.dirname(file));
  return [...all];
}
async function follow(dir) {
  for (let seen = await look(dir); ;) {
    await new Promise((go) => setTimeout(go, EVERY).unref());
    const now = await look(dir);
    for (const file of changed(seen, now)) await fs.stat(file).then((s) => fs.chmod(file, s.mode & 0o7777)).catch(() => {});
    seen = now;
  }
}
function open(port) {
  const outside = Object.values(os.networkInterfaces()).flat().find((n) => n.family === "IPv4" && !n.internal);
  if (!outside) return;
  net.createServer((from) => {
    const to = net.connect(port, "127.0.0.1");
    from.on("error", () => to.destroy()).on("close", () => to.destroy()).pipe(to);
    to.on("error", () => from.destroy()).on("close", () => from.destroy()).pipe(from);
  }).on("error", () => {}).listen(port, outside.address).unref();
}

const port = Number(process.env.MATES_PREVIEW_PORT);
if (port) { open(port); void follow(process.cwd()); }

module.exports = { look, changed };
