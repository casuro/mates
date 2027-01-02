import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { FakeProviders } from "../apps/web/convex/microApps/providers/fake.ts";
import { backend } from "./micro-apps-db.mjs";

// What the tests of work on an app from a Mac and from the cloud at once
// (convex/microApps/localWork.ts) stand on. The platform's real
// functions on the in-memory database, Flue's real check and the builder
// host's real git steps on real repositories; storage is a map, and the
// sandbox a folder its commands run in.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team";
process.env.APPS_DOMAIN = "mates-apps.example";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.CONVEX_SITE_URL = "https://test.convex.site";
process.env.FLUE_MATE_URL = "https://flue.test";
process.env.FLUE_MATE_TOKEN = "flue-token";

const SECRET = "server-secret";
const STARTER = join(import.meta.dir, "../apps/agents/flue/template-app");
const realFetch = globalThis.fetch;
const realNow = Date.now;
const glue = await import("../apps/agents/flue/src/glue.ts");
const project = await import("../apps/agents/flue/src/sandboxes/app-project.ts");
const { saveVersion } = await import("../apps/agents/flue/src/sandboxes/app-save.ts");
const host = await import("../apps/agents/flue/src/sandboxes/host-git.ts");
const work = await import("../apps/web/convex/microApps/localWork.ts");
const { providersFromEnv } = await import("../apps/web/convex/microApps/providers/index.ts");

/** Called once at the top of a test file: its own folder, and everything new for every test. */
export function localWork() {
  const root = mkdtempSync(join(tmpdir(), "local-work-"));
  // git itself: macOS's /usr/bin/git looks it up again at every call.
  const savedPath = process.env.PATH;
  const PATH = `${execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()}:${savedPath}`;
  // Nothing here lives long enough to be tidied, or to survive a power cut.
  mkdirSync(join(root, "no-template"));
  const QUICK = {
    GIT_TEMPLATE_DIR: join(root, "no-template"),
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "maintenance.auto",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.fsync",
    GIT_CONFIG_VALUE_1: "none",
  };
  // The same change on the same version is the same commit in every test, so what was made or checked of it once is known.
  const DATES = { GIT_AUTHOR_DATE: "1800000000 +0000", GIT_COMMITTER_DATE: "1800000000 +0000" };
  const env = { ...process.env, ...QUICK, ...DATES, PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=Mac", "-c", "user.email=mac@example.com", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  let b, cloud, spies, shared, savedFiles, savedMachines, savedDatabases, savedEnv, dirs = 0;
  const flueJobs = { during: null, count: 0 };
  const clock = { now: 0 };

  // What the host's git says of an object named by its full id is the same in every repository that holds it, so it is asked once.
  const realHostGit = host.hostGit;
  const objects = new Map();
  const bare = join(root, "bare.git");
  async function hostGit(args, options) {
    const key = args.join(" ");
    if (objects.has(key)) return objects.get(key);
    if (/^init -q --bare -b main \S+$/.test(key)) {
      // An empty repository, made once and copied.
      if (!existsSync(bare)) {
        const made = await realHostGit([...args.slice(0, -1), bare], { ...options, env: { ...QUICK, ...options.env } });
        if (made.code !== 0) return made;
      }
      cpSync(bare, args.at(-1), { recursive: true });
      return { code: 0, stdout: "", stderr: "" };
    }
    const result = await realHostGit(args, { ...options, env: { ...QUICK, ...options.env } });
    if (result.code === 0 && /^(cat-file blob [0-9a-f]{40}$|ls-tree .*\b[0-9a-f]{40}\b|show [0-9a-f]{40}:|rev-list --max-parents=0 [0-9a-f]{40}$|diff --name-only -z [0-9a-f]{40} [0-9a-f]{40}$)/.test(key)) objects.set(key, result);
    return result;
  }

  // Many tests save the same version on the same parent: Flue checks it once, and hands out the same answer and bundle after.
  const saves = new Map();
  const keyOf = (url) => new URL(url).pathname.slice(1);
  async function flueSave(job) {
    const sent = cloud.objects.get(keyOf(job.bundleUrl));
    if (job.kind !== "save" || !sent) return await saveVersion(job);
    const key = `${job.parent} ${job.commit} ${createHash("sha256").update(sent).digest("hex")}`;
    const known = saves.get(key);
    if (known) {
      cloud.objects.set(keyOf(job.putUrl), known.kept);
      return known.answer;
    }
    const answer = await saveVersion(job);
    if (answer.ok) saves.set(key, { answer, kept: cloud.objects.get(keyOf(job.putUrl)) });
    return answer;
  }

  beforeAll(() => {
    process.env.PATH = PATH;
    // Again: a test file that ran since this one was read may have set its own.
    process.env.FLUE_AGENT_SECRET = "server-secret";
    savedEnv = process.env.MICRO_APPS_PROVIDERS;
    process.env.MICRO_APPS_PROVIDERS = "fake";
    shared = providersFromEnv();
    ({ files: savedFiles, machines: savedMachines, databases: savedDatabases } = shared);
  });
  afterAll(() => {
    process.env.PATH = savedPath;
    Object.assign(shared, { files: savedFiles, machines: savedMachines, databases: savedDatabases });
    if (savedEnv === undefined) delete process.env.MICRO_APPS_PROVIDERS;
    else process.env.MICRO_APPS_PROVIDERS = savedEnv;
    rmSync(root, { recursive: true, force: true });
  });

  const user = (id) => ({ _id: `users:${id}`, clerkId: `c-${id}`, email: `${id}@x.co`, firstName: id });
  beforeEach(() => {
    clock.now = 1_800_000_000_000;
    Date.now = () => clock.now;
    b = backend({
      organizations: [{ _id: "organizations:team", name: "Team" }],
      users: [user("lena"), user("omar"), user("eve")],
      memberships: [
        { _id: "memberships:1", orgId: "organizations:team", userId: "users:lena", status: "active", role: "owner" },
        { _id: "memberships:2", orgId: "organizations:team", userId: "users:omar", status: "active", role: "admin" },
        { _id: "memberships:3", orgId: "organizations:team", userId: "users:eve", status: "active", role: "member" },
      ],
    });
    cloud = new FakeProviders();
    Object.assign(shared, { files: cloud.files, machines: cloud.machines, databases: cloud.databases });
    Object.assign(flueJobs, { during: null, count: 0 });
    const call = async (fn, args) => {
      const [path, name] = getFunctionName(fn).split(":");
      return await (await import(`../apps/web/convex/${path}.ts`))[name]._handler(b.ctx, args);
    };
    spies = [
      spyOn(console, "log").mockImplementation(() => {}),
      spyOn(console, "warn").mockImplementation(() => {}),
      spyOn(host, "hostGit").mockImplementation(hostGit),
      spyOn(glue, "glueSecret").mockReturnValue(SECRET),
      spyOn(glue, "convexClient").mockReturnValue({ query: call, mutation: call, action: call }),
    ];
    globalThis.fetch = async (url, init = {}) => {
      const at = new URL(String(url));
      if (at.href === "https://flue.test/jobs/micro-app-save") {
        flueJobs.count++;
        expect(init.headers.Authorization).toBe("Bearer flue-token");
        const answer = await flueSave(JSON.parse(init.body));
        await flueJobs.during?.();
        return Response.json(answer);
      }
      const key = keyOf(at);
      if (init.method === "PUT") {
        cloud.objects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
        return new Response(null);
      }
      const bytes = cloud.objects.get(key);
      return bytes ? new Response(bytes) : new Response("no such key", { status: 404 });
    };
  });
  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    globalThis.fetch = realFetch;
    Date.now = realNow;
  });

  const session = () => b.rows("microAppSessions")[0];
  const app = () => b.rows("microApps")[0];
  const create = (args = {}, as = "c-lena") => b.call(work.create, { organizationId: "organizations:team", name: "Orders", prompt: "An order list", ...args }, as);

  // A new app's folder, made once and copied.
  const started = join(root, "started");
  function copyStarter(dir) {
    if (dir !== started && existsSync(started)) return cpSync(started, dir, { recursive: true, filter: (path) => path !== join(started, ".git") });
    for (const path of git(STARTER, "ls-files", "-z").split("\0").filter(Boolean)) {
      if (!existsSync(join(STARTER, path))) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      cpSync(join(STARTER, path), join(dir, path));
    }
  }

  // The .git folder after a commit on a clean folder, by what was committed on what.
  const commits = new Map();
  // The bundle of a whole history, by its newest commit.
  const bundles = new Map();
  // The folder a bundle was cloned to, by the bundle.
  const clones = new Map();

  /** A Mac's folder of the app: from the starter, from a folder of another one, or from Casuro's saved history. */
  function mac(from = null) {
    const dir = join(root, `mac${++dirs}`);
    mkdirSync(dir, { recursive: true });
    let touched = false;
    const it = {
      dir,
      // Always on main here, and its ref in a file of its own: read without starting git.
      head: () => readFileSync(join(dir, ".git/refs/heads/main"), "utf8").trim(),
      write: (path, text) => {
        touched = true;
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      },
      read: (path) => readFileSync(join(dir, path), "utf8"),
      commit: (path, text, message = `change ${path}`) => {
        // Made before in another folder on the same version: its .git is copied.
        const key = JSON.stringify([it.head(), path, String(text).length > 10_000 ? ++dirs : text, message]);
        const clean = !touched;
        const known = clean ? commits.get(key) : null;
        it.write(path, text);
        if (known) {
          rmSync(join(dir, ".git"), { recursive: true });
          cpSync(known, join(dir, ".git"), { recursive: true });
        } else {
          git(dir, "add", "-A");
          git(dir, "commit", "-q", "-m", message);
          if (clean) {
            const kept = join(root, `commit${++dirs}`);
            cpSync(join(dir, ".git"), kept, { recursive: true });
            commits.set(key, kept);
          }
        }
        touched = false;
        return it.head();
      },
      bundle: (...args) => {
        const known = args.length ? null : bundles.get(it.head());
        if (known) return known;
        const file = join(root, `out${++dirs}.bundle`);
        git(dir, "bundle", "create", "-q", file, ...(args.length ? args : ["HEAD", "main"]));
        const bytes = readFileSync(file);
        if (!args.length) bundles.set(it.head(), bytes);
        return bytes;
      },
      /** Uploads and saves as a Mac does. */
      send: async (appId, parent, { message = "From the Mac", bytes = null, device = "mac-1", as = "c-lena", upload = true } = {}) => {
        const commit = it.head();
        const urls = await b.call(work.saveUrls, { appId, parent, commit, device }, as);
        if ("refused" in urls) return urls;
        if (urls.putUrl && upload) await fetch(urls.putUrl, { method: "PUT", body: bytes ?? it.bundle() });
        return await b.call(work.save, { appId, parent, commit, message, by: "Claude Code", device }, as);
      },
      /** Takes the newest saved version in, as sync does. */
      take: async (appId, as = "c-lena") => {
        const newest = await b.call(work.head, { appId }, as);
        const file = join(root, `in${++dirs}.bundle`);
        writeFileSync(file, new Uint8Array(await (await fetch(newest.bundleUrl)).arrayBuffer()));
        git(dir, "fetch", "-q", file, "refs/heads/main");
        return newest.commit;
      },
    };
    if (typeof from === "string") {
      cpSync(from, dir, { recursive: true });
    } else if (from) {
      const key = createHash("sha256").update(from).digest("hex");
      if (!clones.has(key)) {
        const file = join(root, `in${++dirs}.bundle`);
        const kept = join(root, `clone${dirs}`);
        writeFileSync(file, from);
        git(root, "clone", "-q", "-b", "main", file, kept);
        clones.set(key, kept);
      }
      cpSync(clones.get(key), dir, { recursive: true });
    } else {
      if (!existsSync(started)) {
        mkdirSync(started);
        git(started, "init", "-q", "-b", "main");
        copyStarter(started);
        // Files over the threshold go into one pack, not an object each: every copy is quicker to make and to delete.
        git(started, "-c", "core.bigFileThreshold=1", "add", "-A");
        git(started, "commit", "-q", "-m", "Starter");
      }
      cpSync(started, dir, { recursive: true });
    }
    return it;
  }

  /** A Mac's folder with one commit on the starter, made once and copied. */
  const begun = new Map();
  function macWith(path, text) {
    const key = `${path}\0${text}`;
    if (!begun.has(key)) {
      const it = mac();
      it.commit(path, text);
      const kept = join(root, `begun${++dirs}`);
      cpSync(it.dir, kept, { recursive: true });
      begun.set(key, kept);
    }
    return mac(begun.get(key));
  }

  /** The files of the app as Casuro would hand them out now. */
  const savedApp = async (appId, as = "c-lena") => {
    const { bundleUrl } = await b.call(work.head, { appId }, as);
    return mac(new Uint8Array(await (await fetch(bundleUrl)).arrayBuffer()));
  };
  const inHistory = (repo, commit) => spawnSync("git", ["merge-base", "--is-ancestor", commit, "HEAD"], { cwd: repo.dir, env }).status === 0;

  /** A sandbox that is a folder: /home/user is inside it, and what needs the network is said to have worked. */
  function sandbox() {
    const home = join(root, `box${++dirs}`);
    mkdirSync(join(home, "app"), { recursive: true });
    const at = (text) => text.replaceAll("/home/user", home);
    const ran = [];
    return {
      sandboxId: `box-${dirs}`,
      dir: join(home, "app"),
      ran,
      commands: {
        run: async (command, { cwd = "/home/user" } = {}) => {
          ran.push(command);
          if (/bun install|migrate\.mjs/.test(command)) return { exitCode: 0, stdout: "", stderr: "" };
          const out = spawnSync("sh", ["-c", at(command)], { cwd: at(cwd), env, encoding: "utf8" });
          if (out.status !== 0) throw Object.assign(new Error("exit"), { exitCode: out.status, stdout: out.stdout, stderr: out.stderr });
          return { exitCode: 0, stdout: out.stdout, stderr: out.stderr };
        },
      },
      files: {
        exists: async (path) => existsSync(at(path)),
        read: async (path, options) => (options?.format === "bytes" ? new Uint8Array(readFileSync(at(path))) : readFileSync(at(path), "utf8")),
        write: async (path, data) => {
          for (const file of Array.isArray(path) ? path : [{ path, data }]) {
            mkdirSync(dirname(at(file.path)), { recursive: true });
            writeFileSync(at(file.path), file.data instanceof Blob ? new Uint8Array(await file.data.arrayBuffer()) : file.data);
          }
        },
        remove: async (path) => rmSync(at(path), { recursive: true, force: true }),
      },
    };
  }
  const openSandbox = async (sessionId) => {
    const box = sandbox();
    await project.prepareWorkspace(box, sessionId, session().headCommit ?? null);
    return box;
  };
  const write = (box, path, text) => {
    mkdirSync(dirname(join(box.dir, path)), { recursive: true });
    writeFileSync(join(box.dir, path), text);
  };
  const read = (box, path) => readFileSync(join(box.dir, path), "utf8");
  const turn = (box, sessionId, asked = "Change it") => project.commitTurn(box, sessionId, { asked });

  /** An app with a first version, saved from a Mac. */
  async function saved() {
    const made = await create();
    const first = macWith("src/list.ts", "one\ntwo\nthree\nfour\nfive\n");
    await first.send(made.appId, null);
    return { ...made, first, base: first.head() };
  }

  return {
    root, git, clock, flueJobs, create, session, app, copyStarter, mac, macWith, saved, savedApp, inHistory, sandbox, openSandbox, write, read, turn,
    /** This test's database and storage. */
    fresh: () => ({ b, cloud }),
  };
}
