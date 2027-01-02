// Where the apps built on this Mac run: a small Linux computer of Mates' own (a Colima profile named "mates"), and in it one container for each part of an app.
// Only an app's own files are on the Mac. Its packages, build and database are in there, so macOS never sees them. The person's own Colima profile,
// Docker settings and active context are never touched: everything goes over our own socket, with settings of our own.
//
// createKit({ dir, apps, idleMs? }) -> {
//   state(): { is: "none" } | { is: "downloading", done, total } (bytes) | { is: "ready" } | { is: "failed", why, code: "offline"|"download"|"disk"|"broken" }
//   able: boolean                 this Mac can run them (Apple silicon)
//   size: number                  bytes to fetch in all, for the button
//   get(): Promise<void>          starts it and makes the image; a second call joins the first; rejects with state().why; resolves quietly after cancel()
//   cancel(): void                back to what was there before
//   remove(): Promise<void>       deletes it with every app's packages and preview data (no app's code). Stop the apps first (projects.stopAll)
//   on(cb): off                   cb(state) at each change
//   and for project.cjs and git.cjs:
//   up(): Promise<string>         it runs, with our image; the answer names it, so that what was kept in another one is not counted on
//   docker(args, { input, stop, timeout }): Promise<{ ok, code, log, out }>, follow(args): child process
//   hand(dir, command, args, { input, env, timeout })   Mates' own hand in an app's folder, with no network; pass(dir): a file both sides see
//   hold(id), release(id)         a preview runs: it stays on. Otherwise it goes off when nothing was asked for `idleMs`
//   forget(id), down(): Promise<void>, kill(): void
// }

const { spawn } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PROFILE = "mates", MEMORY = 3, CPUS = 2, DISK = 30; // GB; the disk only takes what is used
const TOOLS = [
  { name: "postgres", image: "postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8", size: 160_000_000 },
  { name: "node", image: "node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214", size: 80_000_000 },
  { name: "bun", image: "oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d", size: 115_000_000 },
];
const GIT = 45_000_000; // git and what it needs, from Debian
const [POSTGRES, NODE, BUN] = TOOLS.map((t) => t.image);
// Every process is the person's own number, and never root: files made in an app's folder are theirs. The folders are there so that a new volume belongs to them.
const FILE = `FROM ${NODE} AS node
FROM ${BUN} AS bun
FROM ${POSTGRES}
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates libstdc++6 libatomic1 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ARG OWNER
RUN ln -s bun /usr/local/bin/bunx && useradd -o -u $OWNER -m mates && mkdir -p /app/node_modules /app/.next /store /data /own && chown -R $OWNER /app /store /data /own
ENV PATH=/usr/local/bin:/usr/lib/postgresql/17/bin:/usr/bin:/bin LANG=C.UTF-8
ENTRYPOINT []
CMD ["sleep", "infinity"]
`;
const IMAGE = `mates-app:${createHash("sha256").update(FILE).digest("hex").slice(0, 12)}`;
/** For every container: not root, nothing extra allowed, gone when it ends. */
const BOX = ["--rm", "--init", "--label", "mates", "--user", `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "1024"];
const PLACES = ["/opt/homebrew/bin", "/usr/local/bin"];
const LOG = 200_000;
const HANGS = 45_000;

// An app may reach the internet, which its packages and fonts need, but not this Mac, nor anything on the person's own network. Its database
// is told by the bridge Docker made for the app, not by an address: an office network may have the same ones.
const WALL = `iptables -N MATES 2>/dev/null || iptables -F MATES
iptables -A MATES -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
iptables -A MATES -i br-+ -o br-+ -p tcp --dport 5432 -j RETURN
iptables -A MATES -d 192.168.5.0/24 -p udp --dport 53 -j RETURN
iptables -A MATES -d 192.168.5.0/24 -p tcp --dport 53 -j RETURN
for net in 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16; do iptables -A MATES -d $net -j REJECT; done
iptables -C DOCKER-USER -j MATES 2>/dev/null || iptables -I DOCKER-USER -j MATES
`;
const quote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
/** Colima does not mount a folder with a space in its path (its line in fstab is cut there), and ours has one: it is mounted by hand.
 *  The cut line must not be there when this computer next starts: its system then goes into its emergency mode, and about every second time it never answers. So it is left as a comment. 9: this computer was made for another folder. */
const folder = (dir) => `tag=$(grep -F ${quote(`${dir}\tvirtiofs`)} /etc/fstab | cut -f1 | tr -d '#')
[ -n "$tag" ] || exit 9
mountpoint -q ${quote(dir)} || { mkdir -p ${quote(dir)}; mount -t virtiofs "$tag" ${quote(dir)}; }
sed -i '/ .*\\tvirtiofs\\t/s/^[^#]/#&/' /etc/fstab && sync`;

/** Runs one to its end: { ok, code, log, out }. `log` is all it said, the last of it; `out` what it answered. */
function call(command, args, { input, stop, timeout = 120_000, env }) {
  return new Promise((resolve) => {
    let log = "", out = "", late = null, hard = null, slow = false, done = false;
    const child = spawn(command, args, { cwd: "/", env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const end = (code, more = "") => { if (done) return; done = true; clearTimeout(late); clearTimeout(hard); stop?.removeEventListener("abort", cut); resolve({ ok: code === 0, code, log: (log + more).trim(), out }); };
    const cut = () => { child.kill(); hard = setTimeout(() => child.kill("SIGKILL"), 3000); };
    const over = (code) => end(code ?? -1, stop?.aborted ? "\nStopped." : slow ? "\nIt took too long and was ended." : "");
    child.on("error", (e) => end(-1, e.message)).on("close", over).on("exit", (code) => setTimeout(over, 2000, code).unref()); // a helper it leaves running may hold the line open
    child.stdout.setEncoding("utf8").on("data", (d) => { out += d; log = (log + d).slice(-LOG); });
    child.stderr.setEncoding("utf8").on("data", (d) => { log = (log + d).slice(-LOG); });
    if (input !== undefined) child.stdin.on("error", () => {}).end(input);
    late = setTimeout(() => { slow = true; cut(); }, timeout);
    if (stop?.aborted) cut(); else stop?.addEventListener("abort", cut, { once: true });
  });
}

function createKit({ dir, apps, idleMs = 15 * 60_000, able = process.platform === "darwin" && process.arch === "arm64", run = call, find = (name) => PLACES.map((p) => path.join(p, name)).find((p) => fs.existsSync(p)) }) {
  const mark = path.join(dir, "image"), base = path.join(os.homedir(), ".colima"), socket = path.join(base, PROFILE, "docker.sock");
  const removed = path.join(dir, "removed"), kept = (id) => ["modules", "store", "next", "db"].map((n) => `mates-${id}-${n}`);
  const gone = () => { try { return fs.readFileSync(removed, "utf8").split("\n").filter(Boolean); } catch { return []; } };
  const size = TOOLS.reduce((n, t) => n + t.size, GIT);
  const env = { HOME: os.homedir(), USER: os.userInfo().username, PATH: `${PLACES.join(":")}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: "en_US.UTF-8", COLIMA_HOME: base, DOCKER_CONFIG: path.join(dir, "docker"), DOCKER_BUILDKIT: "0" };
  const heard = new Set(), held = new Set(), hands = new Map();
  let now = null, getting = null, stop = null, on = null, closing = null, timer = null, started = false;

  const made = () => { try { return fs.readFileSync(mark, "utf8") === IMAGE; } catch { return false; } };
  const state = () => now ?? { is: made() ? "ready" : "none" };
  const is = (next) => { now = next; for (const cb of heard) cb(state()); };
  const colima = (args, more) => run(find("colima"), args, { env, ...more });
  const line = (args) => ["-H", `unix://${socket}`, ...args];
  const raw = (args, more) => run(find("docker"), line(args), { env, ...more });
  const broken = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.log.slice(-600)}`); return r; };

  function rest() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (held.size) rest(); else void down(); }, idleMs);
    timer.unref?.();
  }

  // ---- the computer ----

  async function boot(signal, tell) {
    if (!["colima", "limactl", "docker"].every(find)) throw Object.assign(new Error("Building on this Mac needs Colima and Docker."), { said: true, code: "broken" });
    fs.mkdirSync(apps, { recursive: true });
    fs.mkdirSync(env.DOCKER_CONFIG, { recursive: true });
    const more = { stop: signal, timeout: 10 * 60_000 };
    const start = (mount, timeout) => colima(["start", PROFILE, "--activate=false", "--ssh-config=false", "--template=false", "--runtime", "docker", "--vm-type", "vz", "--mount-type", "virtiofs", "--cpus", String(CPUS), "--memory", String(MEMORY), "--disk", String(DISK), "--mount", `${mount}:w`], { ...more, timeout });
    // One that is there starts in seconds. An earlier Mates left the cut line in it (see folder()), and then it may hang, each time. A start with an
    // empty folder that has no space in its path takes the line out, even one that hangs itself: the second of those is clean, and so is ours after it.
    const begin = async () => {
      const old = fs.existsSync(path.join(base, "_lima", `colima-${PROFILE}`, "disk")), r = await start(apps, old ? HANGS : more.timeout);
      if (r.ok || !old || signal?.aborted) return r;
      const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mates-start-")));
      try {
        for (let n = 2, ok = false; n && !ok && !signal?.aborted; n--) {
          await colima(["stop", PROFILE, "-f"], more);
          ({ ok } = await start(plain, HANGS));
        }
        await colima(["stop", PROFILE], more);
        return await start(apps, more.timeout);
      } finally { fs.rmSync(plain, { recursive: true, force: true }); }
    };
    started = true;
    if (!(await raw(["version"], { stop: signal, timeout: 5000 })).ok) broken(await begin(), "Colima did not start");
    const ready = () => colima(["ssh", "-p", PROFILE, "--", "sudo", "sh", "-s"], { ...more, input: `set -e\n${folder(apps)}\n${WALL}` });
    let wall = await ready();
    if (wall.code === 9) { await colima(["stop", PROFILE], more); broken(await begin(), "Colima did not start"); wall = await ready(); } // it was made for another folder
    broken(wall, "The apps could not be closed off from this Mac");
    signal?.throwIfAborted();
    if (!(await raw(["image", "inspect", IMAGE], more)).ok) {
      tell(size * 0.1);
      let done = size * 0.1;
      for (const t of TOOLS) { broken(await raw(["pull", "-q", t.image], { ...more, timeout: 20 * 60_000 }), "The image could not be fetched"); tell(done += t.size * 0.8); signal?.throwIfAborted(); }
      broken(await raw(["build", "-t", IMAGE, "--build-arg", `OWNER=${process.getuid?.() ?? 1000}`, "-"], { ...more, input: FILE, timeout: 20 * 60_000 }), "The image could not be made");
    }
    fs.writeFileSync(mark, IMAGE);
    // What another run of Mates left on, and what was kept of apps that were removed while this was off.
    const left = (await raw(["ps", "-aq", "--filter", "label=mates"])).out.split("\n").filter(Boolean);
    if (left.length) await raw(["rm", "-f", ...left]);
    for (const id of gone()) await raw(["volume", "rm", "-f", ...kept(id)]);
    fs.rmSync(removed, { force: true });
    return broken(await raw(["info", "--format", "{{.ID}}"]), "Docker does not answer").out.trim();
  }
  async function up(signal, tell = () => {}) {
    await closing;
    rest();
    on ??= boot(signal, tell).catch((e) => { on = null; throw e; });
    return on;
  }
  async function docker(args, more) {
    await up();
    const r = await raw(args, more);
    if (!r.ok && /Cannot connect to the Docker daemon|failed to connect to the docker API/i.test(r.log)) { on = null; hands.clear(); } // it was ended from outside: the next one starts it again
    rest();
    return r;
  }
  function down() {
    clearTimeout(timer);
    if (closing || !started) return closing ?? Promise.resolve();
    return (closing = (async () => { await on?.catch(() => {}); on = null; hands.clear(); held.clear(); await colima(["stop", PROFILE], { timeout: 90_000 }); started = false; })().finally(() => { closing = null; }));
  }

  // ---- Mates' own hand in an app's folder ----
  // An app's code may turn a folder of its own into a link while Mates writes there. In here a link leads no further than the same app. And
  // what is written from in here is seen at once by the preview, which a write on the Mac is not.

  function place(where) {
    const [id, ...rest_] = path.relative(apps, where).split(path.sep);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("There is no such app.");
    return { id, inside: ["/own", ...rest_].join("/") };
  }
  async function hand(where, command, args, { input, env: extra = {}, timeout = 120_000, stop: signal } = {}) {
    const { id, inside } = place(where), name = `mates-${id}-hand`;
    await up();
    if (!hands.has(id)) hands.set(id, (async () => broken(await docker(["run", "-d", "--name", name, ...BOX, "--network", "none", "--mount", `type=bind,src=${path.join(apps, id)},dst=/own`, IMAGE]), "The app's folder could not be opened"))().catch((e) => { hands.delete(id); throw e; }));
    await hands.get(id);
    return docker(["exec", ...(input === undefined ? [] : ["-i"]), "-w", inside, ...Object.entries({ HOME: "/tmp", ...extra }).flatMap(([k, v]) => ["-e", `${k}=${v}`]), name, command, ...args], { input, timeout, stop: signal });
  }
  function pass(where) { const { id } = place(where), name = `pass-${randomBytes(6).toString("hex")}`; return { here: path.join(apps, id, name), there: `/own/${name}` }; }

  function why(e) {
    if (e.said) return { why: e.message, code: e.code };
    if (/no space left|ENOSPC/i.test(e.message)) return { why: "There is not enough free space on this Mac.", code: "disk" };
    if (/no such host|network is unreachable|i\/o timeout|could not resolve/i.test(e.message)) return { why: "There is no internet connection.", code: "offline" };
    return /could not be fetched|could not be made/.test(e.message) ? { why: "The download did not work. Try again.", code: "download" } : { why: "The tools did not start. Try again.", code: "broken" };
  }

  return {
    able, size, state, up: () => up(), docker, hand, pass, down,
    follow: (args) => spawn(find("docker"), line(args), { cwd: "/", env, stdio: ["ignore", "pipe", "pipe"] }),
    hold: (id) => held.add(id), release: (id) => { held.delete(id); rest(); },
    async forget(id) {
      hands.delete(id);
      if (!on) { if (made()) fs.appendFileSync(removed, `${id}\n`); return; }
      await docker(["rm", "-f", ...["web", "db", "job", "hand"].map((n) => `mates-${id}-${n}`)]);
      await docker(["volume", "rm", "-f", ...kept(id)]);
      await docker(["network", "rm", `mates-${id}`]);
    },
    /** When Mates itself ends: it goes off by itself after that. */
    kill() { if (started && find("colima")) spawn(find("colima"), ["stop", PROFILE], { cwd: "/", env, detached: true, stdio: "ignore" }).unref(); started = false; },
    on(cb) { heard.add(cb); return () => heard.delete(cb); },
    get() {
      if (!able) return Promise.reject(new Error("Building on this Mac needs a Mac with Apple silicon."));
      if (made()) { if (now) is(null); return Promise.resolve(); }
      return (getting ??= (async () => {
        const mine = stop = new AbortController();
        const tell = (done) => is({ is: "downloading", done: Math.min(size, Math.round(done)), total: size });
        tell(0);
        try { await up(mine.signal, tell); is(null); } catch (e) {
          if (mine.signal.aborted) return is(null);
          console.error(`[apps] the tools did not start: ${e.message}`);
          const failed = why(e);
          is({ is: "failed", ...failed });
          throw Object.assign(new Error(failed.why), { code: failed.code });
        } finally { getting = stop = null; }
      })());
    },
    cancel: () => stop?.abort(),
    async remove() {
      stop?.abort();
      await getting?.catch(() => {});
      await down();
      if (find("colima") && fs.existsSync(path.join(base, PROFILE))) broken(await colima(["delete", PROFILE, "--force", "--data"]), "The tools could not be removed");
      await fs.promises.rm(dir, { recursive: true, force: true });
      is(null);
    },
  };
}

module.exports = { createKit, TOOLS, IMAGE, BOX, FILE, REGISTRY: "registry.npmjs.org" };
