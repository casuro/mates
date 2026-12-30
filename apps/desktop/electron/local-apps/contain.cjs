// Everything of an app on this Mac runs in here: its preview, its build, its database, our git on its files. The code is written by an AI and pulls
// in packages from the web, so macOS itself (sandbox-exec, as Chrome, Codex and Claude Code use it) lets a process read the system, the tools and
// what it is given, write only where it is told, and reach nothing on the network but the door below and this computer's passing ports.
//
// What it may not: the person's home, other apps, Mates' own data, the Keychain, the clipboard, other programs, a server on a well-known port here.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const LOG = 200_000; // characters kept of what a command says
const quote = (s) => `"${String(s).replace(/[\\"]/g, "\\$&")}"`;
/** The path as macOS judges it, links followed, also of what is not there yet. */
function real(p) { try { return fs.realpathSync(p); } catch { const up = path.dirname(p); return up === p ? p : path.join(real(up), path.basename(p)); } }
const parents = (p) => { const all = []; for (let at = path.dirname(p); ; at = path.dirname(at)) { all.push(at); if (at === path.dirname(at)) return all; } };

// Next's own helpers talk to it over a port macOS gives out, so those are open. macOS takes one rule for each, and three seconds to read them all:
// only what runs Next asks for them (`local`).
let passing;
const PASSING = () => (passing ??= Array.from({ length: 16 }, (_, i) => `(allow network-outbound ${Array.from({ length: 1024 }, (_n, j) => `(remote tcp "localhost:${49152 + i * 1024 + j}")`).join(" ")})`).join("\n"));

/** read, write: folders and files, and the folders themselves stay where they are; keep: inside those, never written; ports: of this computer, to reach; listen: whether it may answer on this computer; local: see above. */
function profile({ read = [], write = [], keep = [], ports = [], listen = false, local = false }) {
  const reads = [...new Set([...read, ...write].map(real))], writes = [...new Set(write.map(real))], fixed = writes.filter((p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()), under = (list) => list.map((p) => `(subpath ${quote(p)})`).join(" ");
  return `(version 1)
(deny default)
(allow process-exec process-fork)
(allow signal process-info* (target same-sandbox))
(allow sysctl-read)
(allow file-read* (literal "/") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library/Apple") (subpath "/private/etc") (subpath "/private/var/db/timezone") (subpath "/private/var/db/dyld") (subpath "/private/var/select") (subpath "/dev"))
(allow file-read-metadata (literal "/etc") (literal "/var") (literal "/tmp") (literal "/private") ${[...new Set(reads.flatMap(parents))].map((p) => `(literal ${quote(p)})`).join(" ")})
(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/tty"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger") (global-name "com.apple.logd") (global-name "com.apple.FSEvents") (global-name "com.apple.trustd") (global-name "com.apple.trustd.agent"))
(allow ipc-posix-shm* ipc-sysv-shm ipc-sysv-sem)
${reads.length ? `(allow file-read* file-test-existence ${under(reads)})` : ""}
${writes.length ? `(allow file-write* ${under(writes)})` : ""}
${keep.length ? `(deny file-write* ${under(keep.map(real))})` : ""}
${fixed.length ? `(deny file-write-unlink ${fixed.map((p) => `(literal ${quote(p)})`).join(" ")})` : ""}
${listen ? `(allow network-bind network-inbound (local ip "localhost:*"))` : ""}
${ports.length ? `(allow network-outbound ${ports.map((p) => `(remote tcp "localhost:${Number(p)}")`).join(" ")})` : ""}
${local ? PASSING() : ""}
`;
}

/**
 * Starts a contained program. The answer is the child process, whose `kill()` takes everything it started along.
 * `rules` as in profile. `file`: where they are written when `local`, since those do not fit on a command line.
 */
function start(command, args, { rules, file, cwd, env, stdio = ["ignore", "pipe", "pipe"] }) {
  const words = profile(rules);
  if (rules.local) { fs.writeFileSync(`${file}.new`, words, { mode: 0o600 }); fs.renameSync(`${file}.new`, file); } // another may be reading it
  const child = spawn("/usr/bin/sandbox-exec", [...(rules.local ? ["-f", file] : ["-p", words]), command, ...args], { cwd, env, stdio, detached: true });
  const alone = child.kill.bind(child);
  child.kill = (signal = "SIGTERM") => { try { return process.kill(-child.pid, signal); } catch { return alone(signal); } };
  return child;
}

/** Runs one to its end: { ok, code, log, out }. `log` is all it said, the last of it; `out` what it answered. `stop`: a signal that ends it. */
function run(command, args, { stop, timeout = 60_000, input, ...how }) {
  return new Promise((resolve) => {
    let log = "", out = "", late, hard;
    const child = start(command, args, { ...how, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const end = (code, more = "") => {
      clearTimeout(late); clearTimeout(hard); stop?.removeEventListener("abort", cut);
      resolve({ ok: code === 0, code, log: (log + more).trim(), out });
    };
    const cut = () => { child.kill(); hard = setTimeout(() => child.kill("SIGKILL"), 3000); };
    child.on("error", (e) => end(-1, e.message));
    child.on("exit", () => child.kill("SIGKILL")); // what it left running
    child.on("close", (code) => end(code ?? -1, stop?.aborted ? "\nStopped." : hard ? "\nIt took too long and was ended." : ""));
    child.stdout.setEncoding("utf8").on("data", (d) => { out += d; log = (log + d).slice(-LOG); });
    child.stderr.setEncoding("utf8").on("data", (d) => { log = (log + d).slice(-LOG); });
    if (input !== undefined) child.stdin.on("error", () => {}).end(input);
    late = setTimeout(cut, timeout);
    if (stop?.aborted) cut(); else stop?.addEventListener("abort", cut, { once: true });
  });
}

/**
 * The one way out: a proxy on this computer that connects to the named hosts only. A contained process is told of it by its environment, and
 * cannot go around it. onRefused(host), onBytes(count) as they come in.
 */
async function createDoor({ hosts, onRefused = () => {}, onBytes = () => {} }) {
  const open = new Set();
  const refuse = (host, socket) => { onRefused(host); socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); };
  const server = http.createServer((req, res) => { let host = "an address"; try { host = new URL(req.url).hostname; } catch { /* as it is */ } onRefused(host); res.writeHead(403).end(); });
  server.on("connect", (req, socket, head) => {
    open.add(socket);
    socket.on("error", () => {}).on("close", () => open.delete(socket));
    const [host, port] = String(req.url).split(":");
    if (port !== "443" || !hosts.includes(host)) return refuse(host, socket);
    const out = net.connect(443, host, () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); out.write(head); out.pipe(socket); socket.pipe(out); });
    open.add(out);
    out.on("data", (d) => onBytes(d.length)).on("error", () => socket.destroy()).on("close", () => { open.delete(out); socket.destroy(); });
    socket.on("close", () => out.destroy());
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address(), url = `http://127.0.0.1:${port}`;
  return {
    port,
    /** NODE_USE_ENV_PROXY: Node's own fetch then goes this way too, so that a refused address is named and does not just fail. */
    env: { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", NODE_USE_ENV_PROXY: "1" },
    close() { server.close(); for (const s of open) s.destroy(); },
  };
}

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once("error", reject).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

module.exports = { profile, start, run, createDoor, freePort, real };
