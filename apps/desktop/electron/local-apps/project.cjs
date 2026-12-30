// The apps built on this Mac: their folders, packages, database, checks and preview.
//
// createProjects({ dir, kit, starter: { write(dir), packages?: { manifest, lock } }, electron?, idleMs? }) -> {
//   list(): string[]                             ids that have a folder here
//   has(id): boolean
//   folder(id): string                           the app's code: a git repository, and what "Open folder" opens
//   create(id): Promise<{ sha }>                 from the starter: code, first commit, packages. An existing one is left as it is
//   fromBundle(id, file, commit): Promise<{ sha }>   the same from a saved history
//   ready(id): Promise<void>                     packages, database, migrations, sample data; after files changed by git (take, merge, restore) call it again
//   remove(id): Promise<void>                    its code goes to the Trash, the rest is deleted
//   needsCloud(id): null | "secrets" | "files" | "ai" | "webhooks" | "sign-in"   what its preview needs that only the cloud has, read from its code
//   write(id, file, text): Promise<void>         a file of its code, contained: a link put there meanwhile leads nowhere. `file` is a checked path
//   drop(id, file): Promise<void>                one file of its code away, in the same way
//   add(id, names[]): Promise<{ ok, log }>       bun add; "name" or "name@range" only. { remove: true } as third argument takes away
//   generate(id): Promise<{ ok, log }>           a migration from src/db/schema.ts (drizzle-kit)
//   migrate(id): Promise<{ ok, log }>            applies drizzle/ to the preview database
//   seed(id): Promise<{ ok, log }>               sample data
//   check(id): Promise<{ ok, log }>              types, lint, names, build: the starter's `check`
//   view(id, shown): void                        its preview is on screen, or no longer; starts and keeps, or lets it stop after idleMs
//   start(id): Promise<{ url }>                  http://127.0.0.1:<port>, answering
//   restart(id): Promise<{ url }>
//   stop(id): Promise<void>                      by its owner: it stays stopped, after Mates was closed too, until start(), restart() or wake()
//   stopped(id): boolean                         whether it was
//   wake(id): void                               its builder has something to do: no longer stopped, and started when it is on screen
//   rest(id): Promise<void>, stopAll(): Promise<void>   off for now; it comes back when it is looked at
//   usage(id): Promise<{ memory: bytes, cpu: percent of one core } | null>   of its containers together; null: nothing runs
//   preview(id): { is: "off"|"stopped"|"starting"|"ready"|"failed", url?, why? }
//   on(cb): off                                  cb(id, preview) at each change
//   log(id, lines = 80): string                  the preview's output
//   look(id, { path = "/", width = 1280, height = 800, screen = 0 }): Promise<Buffer | null>   a JPEG of a hidden view, `screen` heights down; null: the page ends before
//   killAll(): void                              at once, for when the app itself ends
//   cancel(id): void                             ends add/generate/migrate/seed/check under way, which answer { ok: false, log }
// }

// A folder for each app: code/ (the repository) and what Mates notes about it. All that runs is in containers (kit.cjs), with four volumes for each app: its packages,
// what was fetched for them, its build and its database, which holds made-up records only. They see that app and nothing else of this Mac, and get no secret.

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { freePort } = require("./contain.cjs");
const { createGit } = require("./git.cjs");
const { BOX, IMAGE } = require("./kit.cjs");
const { photograph } = require("./look.cjs");

const IDLE = 15 * 60_000, KEPT = 2; // previews nobody looks at: how long, and how many at once
const STARTING = 120_000;
const VISITOR = { id: "you", email: "you@example.com", name: "You", role: "admin" };
const PACKAGE = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*(?:@[\w.^~<>=*|+-]+)?$/i;
const LOG = 200_000;
const NEXT = "node_modules/next/dist/bin/next";
const DATABASE = `set -e
if [ ! -s /data/on/PG_VERSION ]; then
  rm -rf /data/new /data/on
  initdb -D /data/new -U app -A trust -E UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8 --no-sync
  echo "host all all all trust" >> /data/new/pg_hba.conf
  mv /data/new /data/on
fi
exec postgres -D /data/on -c "listen_addresses=*" -c unix_socket_directories= -c shared_buffers=32MB -c fsync=off`;
const ANSWERS = "for i in $(seq 150); do pg_isready -q -h 127.0.0.1 && exit 0; sleep 0.2; done; exit 1";
/** What the starter needs, fetched once for all apps, where no app's folder is: its two files come in by stdin. */
const FETCH = `mkdir /tmp/starter && cd /tmp/starter && node -e 'const fs = require("fs"), all = JSON.parse(fs.readFileSync(0, "utf8")); for (const n in all) fs.writeFileSync(n, all[n])' && exec bun install --config=/dev/null --frozen-lockfile --ignore-scripts`;
/** An app's own store begins with links to that, which it can read and not change. */
const LINK = `const fs = require("fs"), path = require("path"), [from, to] = ["/starter", "/store"], names = (dir) => fs.readdirSync(dir);
const each = (dir, what) => { for (const n of names(dir)) { if (n[0] === "@") for (const m of names(path.join(dir, n))) what(path.join(n, m)); else what(n); } };
each(to, (n) => { const at = path.join(to, n); if (fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at); });
each(from, (n) => { const at = path.join(to, n); if (!n.includes("@@@") || fs.existsSync(at)) return; fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(path.join(from, n), at); });`;
const COLOURS = /\x1b\[[0-9;?]*[A-Za-z]/g;

const WATCH = () => fs.readFileSync(path.join(__dirname, "watch.cjs"), "utf8");
const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const wait = (ms) => new Promise((go) => setTimeout(go, ms));
const answers = (url, ms) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(ms) }).then((r) => { void r.body?.cancel(); return true; }, () => false);

function createProjects({ dir, kit, starter, electron, git = createGit({ kit }), idleMs = IDLE }) {
  const apps = new Map(), heard = new Set();
  const home = (id) => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("There is no such app."); return path.join(dir, id); };
  const folder = (id) => path.join(home(id), "code");
  const has = (id) => fs.existsSync(path.join(folder(id), ".git", "HEAD")); // whatever is gone from its files, its history is not made anew
  // Stopped by hand, it stays so, also after Mates was closed: until it is started by hand, or its builder is given something to do.
  const stopped = (id) => fs.existsSync(path.join(home(id), "stopped"));
  const quiet = (id) => ({ is: stopped(id) ? "stopped" : "off" });
  /** What is known of an app while Mates runs. `last`: one thing at a time, in order; `jobs`: what cancel() ends. */
  function of(id) {
    let a = apps.get(id);
    if (!a) {
      home(id);
      apps.set(id, a = { id, at: (name) => path.join(home(id), name), last: Promise.resolve(), jobs: new Set(), text: "", view: quiet(id), shown: false, used: 0, db: null, web: null, idle: null, stops: 0 });
    }
    return a;
  }
  const next = (a, what) => { const mine = a.last.then(what, what); a.last = mine.catch(() => {}); return mine; };
  const say = (a, text) => { a.text = (a.text + String(text).replace(COLOURS, "")).slice(-LOG); };
  const show = (a, view) => { a.view = view; for (const cb of heard) cb(a.id, view); };
  const need = (id) => { if (!has(id)) throw new Error("This app is not on this Mac."); return of(id); };

  // ---- Mates' own hand in an app's folder ----

  const hand = async (a, script, words, input) => {
    const r = await kit.hand(home(a.id), "sh", ["-c", script, "sh", ...words], { input });
    if (!r.ok) throw new Error(`The app's folder could not be changed: ${r.log.slice(-300)}`);
  };
  // Never through a link: the text is put beside it, and then takes its place.
  const put = (a, file, text) => hand(a, 'mkdir -p -- "$(dirname -- "$1")" && if [ -d "$1" ] && [ ! -L "$1" ]; then rm -rf -- "$1"; fi && cat > "$1.mates-new" && mv -fT -- "$1.mates-new" "$1"', [`code/${file}`], text);
  /** A new code/ appears all at once, and whatever stands there without a history is put aside, not deleted. */
  async function appear(a, make) {
    const code = folder(a.id), fresh = `${code}.new`;
    if (fs.existsSync(fresh)) await hand(a, "rm -rf code.new", []);
    fs.mkdirSync(home(a.id), { recursive: true });
    const sha = await make(fresh);
    if (fs.existsSync(code)) fs.renameSync(code, `${code}.${Date.now()}`);
    fs.renameSync(fresh, code);
    return { sha };
  }

  // ---- running something for an app ----

  const named = (a, what) => `mates-${a.id}-${what}`;
  const volume = (name, to) => ["--mount", `type=volume,src=${name},dst=${to}`];
  /** What its own code and packages run in. Its history cannot be written from there. */
  const inside = (a, env = {}) => [
    ...BOX, "--network", named(a), "--mount", `type=bind,src=${folder(a.id)},dst=/app`, "--mount", `type=bind,src=${path.join(folder(a.id), ".git")},dst=/app/.git,readonly`,
    ...volume(named(a, "modules"), "/app/node_modules"), ...volume(named(a, "next"), "/app/.next"), "-w", "/app",
    ...Object.entries({ HOME: "/tmp", CI: "1", NEXT_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1", ...env }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
  ];
  async function network(a) {
    const r = await kit.docker(["network", "create", named(a)]);
    if (!r.ok && !/already exists/.test(r.log)) throw new Error(`The app could not be started: ${r.log.slice(-300)}`);
  }
  /** A step someone asked for, which cancel() ends. `more`: what docker is told beside that. */
  async function job(a, command, args, { timeout = 180_000, more = [] } = {}) {
    const stop = new AbortController(), name = named(a, "job");
    a.jobs.add(stop);
    try {
      await network(a);
      const { ok, log } = await kit.docker(["run", "--name", name, ...inside(a), ...more, IMAGE, command, ...args], { timeout, stop: stop.signal });
      if (!ok) await kit.docker(["rm", "-f", name]);
      return { ok, log: log.replace(COLOURS, "") };
    } finally { a.jobs.delete(stop); }
  }
  const node = (a, args, more) => job(a, "node", args, more);

  // ---- packages ----

  const wanted = (a) => createHash("sha256").update(`${readText(path.join(folder(a.id), "package.json"))}\n${readText(path.join(folder(a.id), "bun.lock"))}`).digest("hex");
  // An install runs no code of an app or its packages: not their scripts (--ignore-scripts), nor what the app's bunfig.toml names, a "scanner" among it
  // (--config, which is read in its place). And what it fetches is the app's own: an app says in its bun.lock where a package comes from, and Bun would take
  // that one for the same name and version in every app that shares its store.
  const shared = starter?.packages && `mates-starter-${createHash("sha256").update(`${starter.packages.manifest}\n${starter.packages.lock}`).digest("hex").slice(0, 12)}`;
  let fetched = null;
  /** The volume with the starter's packages, or null where they could not be had: an app then fetches its own. */
  const common = () => (fetched ??= (async () => {
    const { manifest, lock } = starter.packages, mark = path.join(dir, "starter-packages"), what = `${await kit.up()} ${shared}`;
    if (readText(mark) === what) return shared;
    const r = await kit.docker(["run", "-i", ...BOX, ...volume(shared, "/store"), "-e", "HOME=/tmp", "-e", "BUN_INSTALL_CACHE_DIR=/store", IMAGE, "sh", "-c", FETCH], { input: JSON.stringify({ "package.json": manifest, "bun.lock": lock }), timeout: 600_000 });
    if (!r.ok) throw new Error(r.log.slice(-300));
    fs.writeFileSync(mark, what);
    const old = (await kit.docker(["volume", "ls", "-q"])).out.split("\n").filter((n) => /^mates-(?:starter-[0-9a-f]{12}|store)$/.test(n) && n !== shared); // "mates-store": the one all apps once wrote in
    if (old.length) await kit.docker(["volume", "rm", ...old]);
    return shared;
  })().catch((e) => { console.error(`[apps] the starter's packages: ${e.message}`); return null; }).finally(() => { fetched = null; }));
  async function install(a, args = null) {
    const stop = new AbortController(), stopped = new Promise((go) => stop.signal.addEventListener("abort", () => go(null)));
    a.jobs.add(stop);
    const from = shared && await Promise.race([common(), stopped]).finally(() => a.jobs.delete(stop));
    if (stop.signal.aborted) return { ok: false, log: "Stopped." };
    const more = [...volume(named(a, "store"), "/store"), "-e", "BUN_INSTALL_CACHE_DIR=/store", ...(from ? ["--mount", `type=volume,src=${from},dst=/starter,readonly`] : [])];
    if (from) await job(a, "node", ["-e", LINK], { more }); // without them it only takes longer
    const bun = ([what, ...rest_]) => job(a, "bun", [what, "--config=/dev/null", "--ignore-scripts", ...rest_], { more, timeout: 600_000 });
    let done = args ? await bun(args) : await bun(["install", "--frozen-lockfile"]);
    if (!args && !done.ok && !/Stopped\.$/.test(done.log)) done = await bun(["install"]);
    if (done.ok) await note(a, "installed", wanted(a));
    return done;
  }
  /** What is in the volumes, noted with the computer they are on: a new one has none of it. */
  const note = async (a, name, what) => fs.writeFileSync(a.at(name), `${await kit.up()} ${what}`);
  const noted = async (a, name, what) => readText(a.at(name)) === `${await kit.up()} ${what}`;
  const installed = (a) => noted(a, "installed", wanted(a));

  // ---- the database ----

  async function database(a) {
    const name = named(a, "db");
    if (a.db && (await kit.docker(["exec", name, "pg_isready", "-q", "-h", "127.0.0.1"])).ok) return;
    a.db = null;
    await network(a);
    await kit.docker(["rm", "-f", name]);
    const r = await kit.docker(["run", "-d", "--name", name, ...BOX, "--network", named(a), "--network-alias", "db", ...volume(name, "/data"), IMAGE, "sh", "-c", DATABASE]);
    if (!r.ok || !(await kit.docker(["exec", name, "sh", "-c", ANSWERS])).ok) {
      const { log } = r.ok ? await kit.docker(["logs", "--tail", "20", name]) : r;
      await kit.docker(["rm", "-f", name]);
      throw new Error(`The database did not start: ${log.slice(-500)}`);
    }
    a.db = { name };
    await settings(a);
  }
  async function closeDatabase(a) {
    if (!a.db) return;
    a.db = null;
    await kit.docker(["stop", "-t", "5", named(a, "db")]);
  }
  /** What the starter reads on this Mac: no secret of Casuro's, so its proxy.ts takes the pretend visitor. The database answers this app's own containers only. */
  async function settings(a) {
    const text = `# Written by Mates. Do not edit or commit.\nCASURO_DEV_VISITOR='${JSON.stringify(VISITOR)}'\nCASURO_SPACE="preview"\nDATABASE_URL="postgres://app:app@db:5432/postgres"\n`, file = path.join(folder(a.id), ".env.local");
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && readText(file) === text) return;
    await put(a, ".env.local", text);
  }
  const migrate = async (a) => { await database(a); return node(a, ["--env-file=.env.local", "scripts/migrate.mjs"]); };
  async function seed(a) {
    await database(a);
    if (!fs.existsSync(path.join(folder(a.id), "scripts/seed.mjs"))) return { ok: true, log: "There is no sample data." };
    return node(a, ["--env-file=.env.local", "scripts/seed.mjs"]);
  }
  async function readyNow(a) {
    if (!(await installed(a))) { const r = await install(a); if (!r.ok) throw new Error(`Its packages could not be installed: ${r.log.slice(-600)}`); }
    let moved = await migrate(a);
    const filled = await noted(a, "filled", "");
    if (!moved.ok && filled) {
      // Its tables come from another line of changes than the code now has: they are made again.
      await closeWeb(a);
      await closeDatabase(a);
      await kit.docker(["volume", "rm", "-f", named(a, "db")]);
      fs.rmSync(a.at("filled"), { force: true });
      moved = await migrate(a);
    }
    if (!moved.ok) throw new Error(`Its database could not be set up: ${moved.log.slice(-600)}`);
    if (!(await noted(a, "filled", ""))) {
      const r = await seed(a);
      if (!r.ok) say(a, `\nThe sample data could not be added: ${r.log}\n`);
      await note(a, "filled", "");
    }
  }

  // ---- the preview ----

  async function closeWeb(a) {
    const child = a.web;
    if (!child) return;
    a.web = null;
    kit.release(a.id);
    await kit.docker(["stop", "-t", "2", named(a, "web")]);
    child.kill();
  }
  async function serve(a) {
    if (a.web && a.view.is === "ready") return { url: a.view.url };
    await closeWeb(a);
    const turn = a.stops;
    show(a, { is: "starting" });
    try {
      await readyNow(a);
      const port = await freePort(), url = `http://127.0.0.1:${port}`;
      await kit.docker(["rm", "-f", named(a, "web")]);
      fs.writeFileSync(a.at("watch.cjs"), WATCH());
      const child = a.web = kit.follow(["run", "--name", named(a, "web"), ...inside(a, { MATES_PREVIEW_PORT: port }), "-p", `127.0.0.1:${port}:${port}`, "--mount", `type=bind,src=${a.at("watch.cjs")},dst=/watch.cjs,readonly`, IMAGE, "node", "--import", "/watch.cjs", NEXT, "dev", "--port", String(port), "--hostname", "127.0.0.1"]);
      kit.hold(a.id);
      let gone = false;
      for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d) => say(a, d));
      child.on("error", (e) => { gone = true; say(a, e.message); });
      child.on("exit", () => { gone = true; if (a.web !== child) return; a.web = null; kit.release(a.id); if (a.view.is === "ready") show(a, { is: "failed", why: "The preview stopped." }); });
      const until = Date.now() + STARTING;
      while (!gone && a.stops === turn && Date.now() < until && !(await answers(`${url}/_casuro/health`, 30_000))) await wait(150);
      if (a.stops !== turn) throw new Error("Stopped.");
      if (gone || Date.now() >= until) throw new Error("The preview did not start.");
      show(a, { is: "ready", url });
      idle(a);
      return { url };
    } catch (e) {
      await closeWeb(a);
      if (a.stops !== turn) { show(a, quiet(a.id)); throw e; }
      say(a, `\n${e.message}\n`);
      show(a, { is: "failed", why: e.message.split(":")[0].replace(/\.?$/, ".") });
      throw e;
    }
  }
  async function halt(a) {
    clearTimeout(a.idle);
    await closeWeb(a);
    await closeDatabase(a);
    if (a.view.is !== quiet(a.id).is) show(a, quiet(a.id));
  }
  /** Used now. One nobody looks at stops after a while, and the one unseen the longest at once when there are more. */
  function idle(a) {
    a.used = Date.now();
    clearTimeout(a.idle);
    if (a.shown) return;
    a.idle = setTimeout(() => (a.jobs.size || a.shown ? idle(a) : void rest(a.id)), idleMs);
    a.idle.unref?.();
    const unseen = [...apps.values()].filter((x) => x.db && !x.shown && !x.jobs.size).sort((x, y) => y.used - x.used);
    for (const old of unseen.slice(KEPT)) if (old !== a) void rest(old.id);
  }
  const step = (id, what) => { const a = need(id); return next(a, async () => { a.used = Date.now(); try { return await what(a); } finally { idle(a); } }); };
  const unmark = (id) => { need(id); fs.rmSync(path.join(home(id), "stopped"), { force: true }); };
  const start = (id) => { unmark(id); return step(id, serve); };
  const cancel = (id) => { for (const j of apps.get(id)?.jobs || []) j.abort(); };
  function stop(id) { need(id); fs.writeFileSync(path.join(home(id), "stopped"), ""); return rest(id); }
  function rest(id) { const a = apps.get(id); if (!a) return Promise.resolve(); a.stops++; cancel(id); return next(a, () => halt(a)); }
  let asked = 0, answer = null;
  /** What each app's containers take, by its id. One question for all of them, and not more than one in two seconds. */
  function measure() {
    if (Date.now() - asked < 2000) return answer;
    asked = Date.now();
    return (answer = kit.docker(["stats", "--no-stream", "--format", "{{json .}}"], { timeout: 15_000 }).then(({ ok, out }) => {
      const all = new Map();
      for (const row of ok ? out.split("\n").filter(Boolean) : []) {
        const { Name, MemUsage, CPUPerc } = JSON.parse(row), id = /^mates-(.+)-(?:web|db|job|hand)$/.exec(Name)?.[1], [, much, unit] = /^([\d.]+)([KMG]?)i?B/i.exec(MemUsage) ?? [];
        if (!id || !much) continue;
        const sum = all.get(id) ?? { memory: 0, cpu: 0 };
        all.set(id, { memory: sum.memory + Math.round(much * 1024 ** " KMG".indexOf(unit.toUpperCase() || " ")), cpu: sum.cpu + (parseFloat(CPUPerc) || 0) });
      }
      return all;
    }));
  }
  function killAll() { kit.kill(); }
  process.once("exit", killAll);

  return {
    has, folder, cancel, start, stop, rest, stopped, killAll,
    wake(id) { if (!stopped(id)) return; unmark(id); const a = of(id); show(a, quiet(id)); if (a.shown) start(id).catch(() => {}); },
    /** Asks only when something of it runs, so that it starts nothing. */
    usage: async (id) => { const a = apps.get(id); return a?.web || a?.db ? (await measure()).get(id) ?? null : null; },
    list: () => { try { return fs.readdirSync(dir).filter((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id) && has(id)); } catch { return []; } },
    create: (id) => next(of(id), async () => {
      if (has(id)) return { sha: await git.init(folder(id)) };
      return appear(of(id), (to) => { starter.write(to); return git.init(to); });
    }),
    fromBundle: (id, file, commit) => next(of(id), async () => {
      if (has(id)) return { sha: await git.head(folder(id)) };
      return appear(of(id), (to) => git.clone(to, file, commit));
    }),
    ready: (id) => step(id, readyNow),
    write: (id, file, text) => put(need(id), file, text),
    drop: (id, file) => hand(need(id), 'rm -f -- "$1"', [`code/${file}`]),
    async remove(id) {
      await rest(id);
      const code = folder(id);
      await kit.forget(id);
      fs.rmSync(path.join(code, ".env.local"), { force: true });
      if (fs.existsSync(code)) { if (electron?.shell) await electron.shell.trashItem(code); else fs.rmSync(code, { recursive: true, force: true }); }
      apps.delete(id);
      fs.rmSync(home(id), { recursive: true, force: true });
    },
    async add(id, names, { remove = false, dev = false } = {}) {
      const list = [names].flat(), bad = list.find((n) => !PACKAGE.test(n));
      if (!list.length || bad !== undefined) return { ok: false, log: `Not the name of a package: ${bad ?? ""}` };
      return step(id, (a) => install(a, remove ? ["remove", ...list] : ["add", ...(dev ? ["--dev"] : []), ...list]));
    },
    generate: (id) => step(id, (a) => node(a, ["node_modules/drizzle-kit/bin.cjs", "generate"])),
    migrate: (id) => step(id, migrate),
    seed: (id) => step(id, seed),
    check: (id) => step(id, async (a) => { if (!(await installed(a))) { const r = await install(a); if (!r.ok) return r; }
      // What a running preview wrote still names pages that are gone.
      return job(a, "sh", ["-c", "rm -rf .next/dev/types; exec bun run check"], { timeout: 600_000 }); }),
    view(id, shown) {
      const a = need(id);
      a.shown = shown;
      idle(a);
      if (shown && !stopped(id) && !["ready", "starting"].includes(a.view.is)) start(id).catch(() => {}); // preview() says so
    },
    restart: (id) => { unmark(id); return step(id, async (a) => { await closeWeb(a); show(a, { is: "starting" }); return serve(a); }); },
    stopAll: async () => { await Promise.all([...apps.keys()].map(rest)); await kit.down(); },
    preview: (id) => apps.get(id)?.view ?? quiet(id),
    on(cb) { heard.add(cb); return () => heard.delete(cb); },
    log: (id, lines = 80) => (apps.get(id)?.text ?? "").trim().split("\n").slice(-lines).join("\n"),
    look: (id, how_) => step(id, async (a) => { if (stopped(id)) throw new Error("The owner stopped this app."); return photograph(electron, (await serve(a)).url, how_); }),
    needsCloud(id) {
      const code = folder(id), manifest = readJson(path.join(code, "casuro.json")) || {}, uses = readJson(path.join(code, "package.json"))?.dependencies || {};
      if (manifest.secrets?.length) return Object.keys(uses).some((n) => n.startsWith("@clerk/")) ? "sign-in" : "secrets";
      if (Object.keys(uses).some((n) => n.startsWith("@clerk/"))) return "sign-in";
      if (manifest.webhooks?.length) return "webhooks";
      const src = path.join(code, "src"), taken = new Set();
      for (const e of fs.existsSync(src) ? fs.readdirSync(src, { recursive: true, withFileTypes: true }) : []) {
        const file = path.join(e.parentPath, e.name);
        if (!e.isFile() || !/\.[cm]?[jt]sx?$/.test(e.name) || file.startsWith(path.join(src, "casuro") + path.sep)) continue;
        for (const m of readText(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@\/casuro["']/g)) for (const n of m[1].split(",")) taken.add(n.trim().split(/\s/)[0]);
      }
      return taken.has("ai") ? "ai" : taken.has("files") ? "files" : null;
    },
  };
}

module.exports = { createProjects, VISITOR };
