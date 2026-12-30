// Finds a command line tool the person installed. An app opened from the Dock has a bare PATH, so the
// usual places are looked in first, and then the person's own shell is asked, for a tool installed
// under a version manager such as nvm or fnm.

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const home = os.homedir();
const PLACES = ["/opt/homebrew/bin", "/usr/local/bin", ...[".local/bin", ".bun/bin", ".volta/bin", ".npm-global/bin", ".claude/local"].map((d) => path.join(home, d))];
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

function fromShell(name) {
  return new Promise((resolve) => {
    const child = execFile(process.env.SHELL || "/bin/zsh", ["-ilc", `command -v ${name}`], { timeout: 8000, encoding: "utf8" }, (_e, out) => {
      const p = String(out || "").trim().split("\n").pop();
      resolve(p && path.isAbsolute(p) ? p : null);
    });
    child.stdin?.end(); // a shell that asks something at its start must not wait for us
  });
}

const found = new Map(); // name -> { near, bin }: where it was found, and the file that led to
/**
 * The tool's real path, or null. Links are followed each time, since an update moves them to the new copy; a
 * version manager's own folder of links does not last, and then the file it led to still will do.
 * `link`: the link itself, for a program that is one file under several names and goes by the one it is called.
 */
async function find(name, { link = false } = {}) {
  const had = found.get(name), now = had && (real(had.near) || real(had.bin));
  if (now) { had.bin = now; return link && real(had.near) ? had.near : now; }
  const near = [...PLACES, ...(process.env.PATH || "").split(path.delimiter)].filter(Boolean).map((d) => path.join(d, name)).find((p) => fs.existsSync(p));
  const at = near || (await fromShell(name)), bin = at && real(at);
  if (bin) found.set(name, { near: at, bin }); else found.delete(name);
  return link && bin ? at : bin;
}

/** PATH for a tool that is itself a Node script: the node it was installed with comes first. */
const pathFor = (bin) => [path.dirname(bin), path.resolve(path.dirname(bin), "../../../../bin"), ...PLACES, process.env.PATH || ""].join(path.delimiter);

/** The app's tools are on this computer: a proxy set for the web must not be asked for them. */
function direct(env) {
  for (const k of ["NO_PROXY", "no_proxy"]) env[k] = [env[k], "127.0.0.1"].filter(Boolean).join(",");
  return env;
}

/** A word that changes when another copy of the tool is installed; null without one. */
async function installed(name) {
  const bin = await find(name), s = bin && fs.statSync(bin, { throwIfNoEntry: false });
  return s ? `${bin} ${s.size} ${s.ctimeMs}` : null;
}

/** The command that updates the tool, by how it was installed. `own` is the tool's own. */
function updating(bin, { npm, own }) {
  const cask = /\/Caskroom\/([^/]+)\//.exec(bin)?.[1];
  if (cask) return `brew upgrade --cask ${cask}`;
  if (bin.includes("/.bun/")) return `bun add -g ${npm}@latest`;
  return bin.includes("/node_modules/") ? `npm install -g ${npm}@latest` : own;
}

module.exports = { installed, updating, find, pathFor, direct };
