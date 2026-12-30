import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { FakeProviders } from "../apps/web/convex/microApps/providers/fake.ts";
import { backend } from "./micro-apps-db.mjs";

// Work on an app from a Mac and from the cloud at once
// (convex/microApps/localWork.ts): the ways it could be lost, tried one by one. The platform's real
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
const { VersionConflict } = await import("../apps/agents/flue/src/sandboxes/app-version.ts");
const { SAVE_LIMITS, saveVersion } = await import("../apps/agents/flue/src/sandboxes/app-save.ts");
const { BUILDER, onBuilderEvent } = await import("../apps/agents/flue/src/app-turns.ts");
const hold = await import("../apps/agents/flue/src/turn-hold.ts");

const root = mkdtempSync(join(tmpdir(), "local-work-"));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Mac", "-c", "user.email=mac@example.com", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let work, builder, apps, b, cloud, spies, shared, savedFiles, savedMachines, savedDatabases, savedEnv, flueJobs, now, dirs = 0;

beforeAll(async () => {
  work = await import("../apps/web/convex/microApps/localWork.ts");
  builder = await import("../apps/web/convex/microApps/builder.ts");
  apps = await import("../apps/web/convex/microApps/apps.ts");
  const { providersFromEnv } = await import("../apps/web/convex/microApps/providers/index.ts");
  savedEnv = process.env.MICRO_APPS_PROVIDERS;
  process.env.MICRO_APPS_PROVIDERS = "fake";
  shared = providersFromEnv();
  ({ files: savedFiles, machines: savedMachines, databases: savedDatabases } = shared);
});
afterAll(() => {
  Object.assign(shared, { files: savedFiles, machines: savedMachines, databases: savedDatabases });
  if (savedEnv === undefined) delete process.env.MICRO_APPS_PROVIDERS;
  else process.env.MICRO_APPS_PROVIDERS = savedEnv;
  rmSync(root, { recursive: true, force: true });
});

const user = (id) => ({ _id: `users:${id}`, clerkId: `c-${id}`, email: `${id}@x.co`, firstName: id });
beforeEach(() => {
  now = 1_800_000_000_000;
  Date.now = () => now;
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
  flueJobs = { during: null, count: 0 };
  const call = async (fn, args) => {
    const [path, name] = getFunctionName(fn).split(":");
    return await (await import(`../apps/web/convex/${path}.ts`))[name]._handler(b.ctx, args);
  };
  spies = [
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(glue, "glueSecret").mockReturnValue(SECRET),
    spyOn(glue, "convexClient").mockReturnValue({ query: call, mutation: call, action: call }),
  ];
  globalThis.fetch = async (url, init = {}) => {
    const at = new URL(String(url));
    if (at.href === "https://flue.test/jobs/micro-app-save") {
      flueJobs.count++;
      expect(init.headers.Authorization).toBe("Bearer flue-token");
      const answer = await saveVersion(JSON.parse(init.body));
      await flueJobs.during?.();
      return Response.json(answer);
    }
    const key = at.pathname.slice(1);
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
  for (const path of git(STARTER, "ls-files", "-z").split("\0").filter(Boolean)) {
    if (!existsSync(join(STARTER, path))) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(join(STARTER, path), join(dir, path));
  }
}

/** A Mac's folder of the app: from the starter, or from Casuro's saved history. */
function mac(from = null) {
  const dir = join(root, `mac${++dirs}`);
  mkdirSync(dir, { recursive: true });
  const it = {
    dir,
    head: () => git(dir, "rev-parse", "HEAD"),
    write: (path, text) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    },
    read: (path) => readFileSync(join(dir, path), "utf8"),
    commit: (path, text, message = `change ${path}`) => {
      it.write(path, text);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", message);
      return it.head();
    },
    bundle: (...args) => {
      const file = join(root, `out${++dirs}.bundle`);
      git(dir, "bundle", "create", "-q", file, ...(args.length ? args : ["HEAD", "main"]));
      return readFileSync(file);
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
  if (from) {
    git(dir, "init", "-q", "-b", "main");
    const file = join(root, `in${++dirs}.bundle`);
    writeFileSync(file, from);
    git(dir, "fetch", "-q", file, "refs/heads/main");
    git(dir, "reset", "-q", "--hard", "FETCH_HEAD");
  } else {
    if (!existsSync(started)) {
      mkdirSync(started);
      git(started, "init", "-q", "-b", "main");
      copyStarter(started);
      git(started, "add", "-A");
      git(started, "commit", "-q", "-m", "Starter");
    }
    cpSync(started, dir, { recursive: true });
  }
  return it;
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

describe("making an app on a Mac", () => {
  test("starts no sandbox, is the same app when asked for again, and a removed one stays removed", async () => {
    const made = await create({ clientId: "mac-app-1" });
    expect(await create({ clientId: "mac-app-1" })).toEqual(made);
    expect(b.rows("microApps")).toHaveLength(1);
    expect(b.scheduled.map((job) => job.name)).toEqual(["microApps/provision:run"]);
    expect(await b.call(work.state, { appId: made.appId }, "c-lena")).toEqual({ commit: null, host: "dynamic", claim: null, restores: true });
    // Someone else's Mac may use the same id for an app of its own.
    expect((await create({ clientId: "mac-app-1" }, "c-omar")).appId).not.toBe(made.appId);
    await b.call(apps.remove, { appId: made.appId }, "c-lena");
    await expect(create({ clientId: "mac-app-1" })).rejects.toThrow("This app was removed.");
    await expect(create({}, "c-eve")).rejects.toThrow("Only an admin");
  });

  test("the first save makes its history the app's, and its description is no longer a message to a cloud builder", async () => {
    const { appId, sessionId } = await create();
    const one = mac();
    const commit = one.commit("casuro.json", JSON.stringify({ secrets: [{ name: "MAIL_KEY", why: "to send" }], webhooks: ["/api/webhooks/mail"] }), "Orders");
    expect(await one.send(appId, null)).toEqual({ ok: true, head: commit });
    expect(session()).toMatchObject({ _id: sessionId, headCommit: commit });
    expect(session().pendingPrompt).toBeUndefined();
    expect(app().neededSecrets.map((s) => s.name)).toEqual(["MAIL_KEY"]);
    expect(app().webhooks).toEqual(["/api/webhooks/mail"]);
    expect(b.rows("microAppCommits")).toMatchObject([{ sha: commit, message: "From the Mac", by: "Claude Code", bundle: app().repo.key }]);
    // The upload is gone; what is kept was written from what was checked.
    expect([...cloud.objects.keys()].filter((key) => key.includes(`/repos/${appId}`))).toEqual([`casuro-platform-fake/${app().repo.key}`]);
    // It opens in the cloud as it is.
    const box = await openSandbox(sessionId);
    expect(git(box.dir, "rev-parse", "HEAD")).toBe(commit);
  });

  test("gone is told apart from trouble", async () => {
    const { appId } = await create();
    const one = mac();
    for (const as of ["c-eve"]) {
      expect(await b.call(work.claim, { appId, device: "m" }, as)).toEqual({ refused: "gone" });
      expect(await b.call(work.head, { appId }, as)).toBeNull();
      expect(await b.call(work.state, { appId }, as)).toBeNull();
      expect(await one.send(appId, null, { as })).toEqual({ refused: "gone" });
      expect(await b.call(work.restore, { appId, commit: one.head() }, as)).toEqual({ refused: "gone" });
      expect(await b.call(work.coverUpload, { appId }, as)).toBeNull();
    }
    await expect(b.call(work.head, { appId }, null)).rejects.toThrow();
  });
});

describe("work that could be lost", () => {
  /** An app with a first version, saved from a Mac. */
  async function saved() {
    const made = await create();
    const first = mac();
    first.commit("src/list.ts", "one\ntwo\nthree\nfour\nfive\n");
    await first.send(made.appId, null);
    return { ...made, first, base: first.head() };
  }

  test("two saves from one parent: one goes through, the other is refused, merges and keeps both", async () => {
    const { appId, first, base } = await saved();
    const other = await savedApp(appId);
    const a = first.commit("src/a.ts", "a\n");
    const c = other.commit("src/c.ts", "c\n");
    const answers = await Promise.all([first.send(appId, base), other.send(appId, base, { device: "mac-2" })]);
    expect(answers.filter((x) => x.ok)).toHaveLength(1);
    const lost = answers.find((x) => x.refused);
    expect(lost).toEqual({ refused: "moved", head: session().headCommit });
    // The refused one's bundle never became the app's, and is not left behind.
    const loser = answers[0].ok ? other : first;
    await loser.take(appId);
    git(loser.dir, "merge", "-q", "-m", "merge", "FETCH_HEAD");
    expect(await loser.send(appId, lost.head, { device: loser === other ? "mac-2" : "mac-1" })).toEqual({ ok: true, head: loser.head() });
    const end = await savedApp(appId);
    expect(inHistory(end, a) && inHistory(end, c)).toBe(true);
  });

  test("a save that lands while another is being checked wins, and the slower one's bundle is dropped", async () => {
    const { appId, first, base } = await saved();
    const other = await savedApp(appId);
    first.commit("src/a.ts", "a\n");
    const quick = other.commit("src/c.ts", "c\n");
    flueJobs.during = async () => {
      flueJobs.during = null;
      expect(await other.send(appId, base)).toEqual({ ok: true, head: quick });
    };
    const key = () => app().repo.key;
    expect(await first.send(appId, base)).toEqual({ refused: "moved", head: quick });
    const kept = [...cloud.objects.keys()].filter((k) => k.includes(`/repos/${appId}/`) && !k.includes("/in/"));
    expect(kept).toHaveLength(2);
    expect(kept).toContain(`casuro-platform-fake/${key()}`);
    expect((await savedApp(appId)).head()).toBe(quick);
  });

  test("an answer that was lost: the same save again is a yes, also once the app moved on", async () => {
    const { appId, first, base } = await saved();
    const a = first.commit("src/a.ts", "a\n");
    await first.send(appId, base);
    const jobs = flueJobs.count;
    expect(await first.send(appId, base)).toEqual({ ok: true, head: a });
    const next = await savedApp(appId);
    const later = next.commit("src/b.ts", "b\n");
    await next.send(appId, a);
    expect(await first.send(appId, base)).toEqual({ ok: true, head: later });
    expect(flueJobs.count).toBe(jobs + 1);
    expect(b.rows("microAppCommits")).toHaveLength(3);
  });

  test("a save during a cloud turn waits for it; one that got in anyway is merged into the turn's version", async () => {
    const { appId, sessionId, first, base } = await saved();
    const box = await openSandbox(sessionId);
    expect(await hold.holdTurn(sessionId)).toBe(base);
    write(box, "src/cloud.ts", "cloud\n");
    const a = first.commit("src/a.ts", "a\n");
    expect(await first.send(appId, base)).toMatchObject({ refused: "busy", by: "Mates" });
    // The host stopped renewing (a restart), and the Mac's save went through under the turn.
    now += 4 * 60_000;
    expect(await first.send(appId, base)).toEqual({ ok: true, head: a });
    const done = await turn(box, sessionId);
    expect(session().headCommit).toBe(done.sha);
    const end = await savedApp(appId);
    expect(end.head()).toBe(done.sha);
    expect(inHistory(end, a)).toBe(true);
    expect([end.read("src/a.ts"), end.read("src/cloud.ts")]).toEqual(["a\n", "cloud\n"]);
    await hold.endTurn(sessionId);
  });

  test("both changed the same lines: nothing is saved over, the builder gets the marks, and its answer holds both", async () => {
    const { appId, sessionId, first, base } = await saved();
    const box = await openSandbox(sessionId);
    write(box, "src/list.ts", "one\ntwo\nCLOUD\nfour\nfive\n");
    const a = first.commit("src/list.ts", "one\ntwo\nMAC\nfour\nfive\n");
    await first.send(appId, base);
    const conflict = await turn(box, sessionId).catch((error) => error);
    expect(conflict).toBeInstanceOf(VersionConflict);
    expect(conflict.files).toEqual(["src/list.ts"]);
    expect(session().headCommit).toBe(a);
    // Asked to commit with the marks still there: no.
    expect(await turn(box, sessionId).catch((error) => error)).toBeInstanceOf(VersionConflict);
    expect(await project.takeNewestVersion(box, sessionId, a).catch((error) => error)).toBeInstanceOf(VersionConflict);
    expect(read(box, "src/list.ts")).toContain("CLOUD");
    write(box, "src/list.ts", "one\ntwo\nMAC and CLOUD\nfour\nfive\n");
    const done = await turn(box, sessionId, "Both");
    expect(session().headCommit).toBe(done.sha);
    const end = await savedApp(appId);
    expect(inHistory(end, a)).toBe(true);
    expect(end.read("src/list.ts")).toContain("MAC and CLOUD");
  });

  test("a paused sandbox with an old history takes the newest version before its turn, unsaved work included", async () => {
    const { appId, sessionId, first, base } = await saved();
    const box = await openSandbox(sessionId);
    write(box, "src/left.ts", "left by a turn that was cut off\n");
    first.commit("src/a.ts", "a\n");
    const a = first.commit("package.json", first.read("package.json").replace('"private": true', '"private": true, "x": 1'));
    await first.send(appId, base);
    // Opened for its preview only: what is unsaved there is not touched.
    expect(await project.takeNewestVersion(box, sessionId, a, { quiet: true })).toBeNull();
    box.ran.length = 0;
    const taken = await project.takeNewestVersion(box, sessionId, a);
    expect(taken).toContain("src/a.ts");
    expect(box.ran.some((command) => command.includes("bun install"))).toBe(true);
    expect(read(box, "src/left.ts")).toContain("cut off");
    // The turn itself changes nothing more, and the work from before is saved all the same.
    const done = await turn(box, sessionId);
    const end = await savedApp(appId);
    expect(end.head()).toBe(done.sha);
    expect(end.read("src/left.ts")).toContain("cut off");
    expect(inHistory(end, a)).toBe(true);
    expect(await turn(box, sessionId)).toBeNull();
  });

  test("a clean sandbox opened for its preview shows the newest version", async () => {
    const { appId, sessionId, first, base } = await saved();
    const box = await openSandbox(sessionId);
    const a = first.commit("src/a.ts", "a\n");
    await first.send(appId, base);
    expect(await project.takeNewestVersion(box, sessionId, a, { quiet: true })).toEqual(["src/a.ts"]);
    expect(git(box.dir, "rev-parse", "HEAD")).toBe(a);
    expect(await project.takeNewestVersion(box, sessionId, a)).toBeNull();
  });

  test("a sandbox that only ever held the starter gives way to the app's first version from a Mac", async () => {
    const { appId, sessionId } = await create();
    const box = sandbox();
    copyStarter(box.dir);
    await project.initAppRepo(box);
    const one = mac();
    const commit = one.commit("src/a.ts", "a\n");
    await one.send(appId, null);
    await project.takeNewestVersion(box, sessionId, commit);
    expect(git(box.dir, "rev-parse", "HEAD")).toBe(commit);
  });

  test("a cloud version that could not be uploaded is saved by the next try, with nothing new to commit", async () => {
    const { appId, sessionId } = await saved();
    const box = await openSandbox(sessionId);
    write(box, "src/cloud.ts", "cloud\n");
    const fetching = globalThis.fetch;
    globalThis.fetch = async (url, init) => (init?.method === "PUT" ? new Response("down", { status: 503 }) : fetching(url, init));
    await expect(turn(box, sessionId)).rejects.toThrow("could not be saved (503)");
    globalThis.fetch = fetching;
    const done = await turn(box, sessionId, "Something else");
    expect(done.files).toEqual(["src/cloud.ts"]);
    expect(done.message).toContain("Change it");
    expect((await savedApp(appId)).read("src/cloud.ts")).toBe("cloud\n");
  });

  test("an upload that never came changes nothing, and works once it does", async () => {
    const { appId, first, base } = await saved();
    first.commit("src/a.ts", "a\n");
    expect(await first.send(appId, base, { upload: false })).toEqual({ refused: "missing" });
    expect(session().headCommit).toBe(base);
    expect(await first.send(appId, base)).toEqual({ ok: true, head: first.head() });
  });

  test("Flue out of reach is trouble, not a refusal, and nothing moves", async () => {
    const { appId, first, base } = await saved();
    first.commit("src/a.ts", "a\n");
    const fetching = globalThis.fetch;
    globalThis.fetch = async (url, init) => (String(url).includes("flue.test") ? new Response("", { status: 502 }) : fetching(url, init));
    await expect(first.send(appId, base)).rejects.toThrow("Try again in a minute");
    expect(session().headCommit).toBe(base);
  });

  test("a later upload to the same address cannot change what was saved", async () => {
    const { appId, first, base } = await saved();
    const commit = first.commit("src/a.ts", "a\n");
    const { putUrl } = await b.call(work.saveUrls, { appId, parent: base, commit }, "c-lena");
    await first.send(appId, base);
    await fetch(putUrl, { method: "PUT", body: new Uint8Array([1, 2, 3]) });
    expect((await savedApp(appId)).head()).toBe(commit);
  });

  test("an older host that cannot name a parent may not write over a Mac's version", async () => {
    const { appId, sessionId, base } = await saved();
    await expect(b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: "a".repeat(40), message: "x", files: [] })).rejects.toThrow("newer version");
    expect(session().headCommit).toBe(base);
    expect((await savedApp(appId)).head()).toBe(base);
    // Its uploads go where they always did, never over a saved version.
    expect((await b.call(builder.repoUrls, { secret: SECRET, sessionId })).putUrl).toContain(`/repos/${appId}.bundle?`);
  });

  test("a cloud turn may not name another app's bundle", async () => {
    const { sessionId, base } = await saved();
    await expect(
      b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: "a".repeat(40), message: "x", files: [], parent: base, bundle: "_platform/repos/other/x.bundle" }),
    ).rejects.toThrow("not where this app's code is kept");
  });

  test("an app from before versions had their own bundles goes on, and its old bundle is still read", async () => {
    const { appId, sessionId } = await create();
    const old = mac();
    const was = old.commit("src/old.ts", "old\n");
    // Saved as an older host did: one address, no parent.
    const { putUrl } = await b.call(builder.repoUrls, { secret: SECRET, sessionId });
    await fetch(putUrl, { method: "PUT", body: old.bundle("--all") });
    await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: was, message: "Old", files: ["src/old.ts"] });
    expect(app().repo.key).toBe(`_platform/repos/${appId}.bundle`);
    const here = await savedApp(appId);
    expect(here.head()).toBe(was);
    const box = await openSandbox(sessionId);
    write(box, "src/cloud.ts", "cloud\n");
    const done = await turn(box, sessionId);
    expect(app().repo.key).toStartWith(`_platform/repos/${appId}/`);
    expect((await savedApp(appId)).head()).toBe(done.sha);
    expect(cloud.objects.has(`casuro-platform-fake/_platform/repos/${appId}.bundle`)).toBe(true);
  });
});

describe("one turn at a time", () => {
  test("a claim keeps others out, on a Mac and in the cloud, until it is given up or runs out", async () => {
    const { appId, sessionId } = await create();
    const claim = (device, as = "c-lena") => b.call(work.claim, { appId, device, deviceName: `${device} name` }, as);
    const renew = (device, as = "c-lena") => b.call(work.renew, { appId, device }, as);
    const until = now + 180_000;
    expect(await claim("m1")).toEqual({ ok: true, until, head: null });
    expect(await claim("m2", "c-omar")).toEqual({ refused: "busy", by: "m1 name", until });
    await expect(hold.holdTurn(sessionId)).rejects.toThrow("m1 name is working on this app.");
    expect(hold.turnHeld(sessionId)).toBe(false);
    expect((await b.call(apps.proxyTarget, { sessionId }, "c-omar")).busyWith).toBe("m1 name");
    // The page may not take the description for a first message either.
    expect(await b.call(apps.takePendingPrompt, { appId }, "c-omar")).toBeNull();
    expect(session().pendingPrompt).toBe("An order list");

    now += 170_000;
    expect(await renew("m1")).toMatchObject({ ok: true, until: now + 180_000 });
    expect(await b.call(work.state, { appId }, "c-omar")).toMatchObject({ claim: { by: "m1 name", device: "m1" } });
    // Someone else's release does nothing.
    await b.call(work.release, { appId, device: "m2" }, "c-omar");
    expect(await claim("m2", "c-omar")).toMatchObject({ refused: "busy" });

    // Closed without a word: it runs out by itself, and the late Mac is told.
    now += 181_000;
    expect((await b.call(work.state, { appId }, "c-lena")).claim).toBeNull();
    expect(await claim("m2", "c-omar")).toMatchObject({ ok: true });
    expect(await renew("m1")).toMatchObject({ refused: "busy", by: "m2 name" });
    await b.call(work.release, { appId, device: "m2" }, "c-omar");
    expect(await hold.holdTurn(sessionId)).toBeNull();
    expect(await claim("m1")).toMatchObject({ refused: "busy", by: "Mates" });
    expect((await b.call(apps.proxyTarget, { sessionId }, "c-lena")).busyWith).toBeUndefined();
    await hold.endTurn(sessionId);
    expect(await claim("m1")).toMatchObject({ ok: true });
  });

  test("a claim that ran out: the late Mac's save is refused by its parent, and nothing of the other's is lost", async () => {
    const { appId, sessionId } = await create();
    const late = mac();
    await late.send(appId, null);
    const base = late.head();
    await b.call(work.claim, { appId, device: "mac-1" }, "c-lena");
    now += 200_000;
    const box = await openSandbox(sessionId);
    await hold.holdTurn(sessionId);
    write(box, "src/cloud.ts", "cloud\n");
    const done = await turn(box, sessionId);
    await hold.endTurn(sessionId);
    late.commit("src/late.ts", "late\n");
    expect(await late.send(appId, base)).toEqual({ refused: "moved", head: done.sha });
    expect(await late.take(appId)).toBe(done.sha);
    git(late.dir, "merge", "-q", "-m", "merge", "FETCH_HEAD");
    expect(await late.send(appId, done.sha)).toMatchObject({ ok: true });
    expect((await savedApp(appId)).read("src/cloud.ts")).toBe("cloud\n");
  });

  test("a waiting message that is cancelled does not free the app while the reply goes on", async () => {
    const { appId, sessionId } = await create();
    const event = (type, submissionId, outcome) => onBuilderEvent({ type, agentName: BUILDER, instanceId: sessionId, submissionId, outcome });
    const other = () => b.call(work.claim, { appId, device: "m1" }, "c-lena");
    event("submission_running", "sub_1");
    await hold.holdTurn(sessionId);
    await event("submission_settled", "sub_waiting", "aborted");
    expect(hold.turnHeld(sessionId)).toBe(true);
    expect(await other()).toMatchObject({ refused: "busy", by: "Mates" });
    await event("submission_settled", "sub_1", "completed");
    await hold.endTurn(sessionId);
    for (let i = 0; i < 50 && session().turnClaim; i++) await new Promise((r) => setTimeout(r, 5));
    expect(await other()).toMatchObject({ ok: true });
  });

  test("Mates out of reach does not stop a cloud turn", async () => {
    const { sessionId } = await create();
    glue.convexClient.mockReturnValue({ mutation: async () => { throw new Error("fetch failed"); } });
    expect(await hold.holdTurn(sessionId)).toBeUndefined();
    await hold.endTurn(sessionId);
  });
});

describe("what may not be saved", () => {
  async function fresh() {
    const made = await create();
    const one = mac();
    one.commit("src/a.ts", "a\n");
    await one.send(made.appId, null);
    return { ...made, one, base: one.head() };
  }
  const refusedFor = async (appId, one, parent, why, options) => {
    const before = session().headCommit;
    const answer = await one.send(appId, parent, options);
    expect(answer.refused).toBe("check");
    expect(answer.why).toContain(why);
    expect(session().headCommit).toBe(before);
  };

  test("a history that is not this app's", async () => {
    const { appId, base } = await fresh();
    // The starter again, with none of the app's versions in it.
    const foreign = mac();
    foreign.commit("src/b.ts", "b\n");
    await refusedFor(appId, foreign, base, "does not hold the app's saved history");
    // For a new app: something that never was one of ours.
    const second = await create({ name: "Second" });
    const stranger = mac();
    git(stranger.dir, "checkout", "-q", "--orphan", "x");
    git(stranger.dir, "rm", "-r", "-q", "--cached", ".");
    git(stranger.dir, "add", "package.json");
    git(stranger.dir, "commit", "-q", "-m", "mine");
    git(stranger.dir, "branch", "-M", "main");
    const answer = await stranger.send(second.appId, null);
    expect(answer).toMatchObject({ refused: "check" });
    expect(answer.why).toContain("does not start from Mates' starter");
  });

  test("a cut history, a broken file, and a bundle that is not the commit it was sent as", async () => {
    const { appId, one, base } = await fresh();
    one.commit("src/b.ts", "b\n");
    await refusedFor(appId, one, base, "did not arrive whole", { bytes: one.bundle("main", `^${base}`) });
    await refusedFor(appId, one, base, "did not arrive whole", { bytes: one.bundle().subarray(0, 4000) });
    const other = await savedApp(appId);
    other.commit("src/c.ts", "c\n");
    await refusedFor(appId, one, base, "not the version it was sent as", { bytes: other.bundle() });
    const shallow = join(root, `shallow${++dirs}`);
    git(root, "clone", "-q", "--depth", "1", `file://${one.dir}`, shallow);
    const cut = join(root, `cut${dirs}.bundle`);
    git(shallow, "bundle", "create", "-q", cut, "HEAD", "main");
    await refusedFor(appId, one, base, "did not arrive whole", { bytes: readFileSync(cut) });
    // The whole one still goes through.
    expect(await one.send(appId, base)).toMatchObject({ ok: true });
  });

  test("altered, missing or shadowed platform files", async () => {
    for (const [change, why] of [
      [(one) => one.commit("src/proxy.ts", "export default () => {};\n"), "src/proxy.ts was changed"],
      [(one) => (git(one.dir, "rm", "-q", "src/casuro/signature.ts"), git(one.dir, "commit", "-q", "-m", "x")), "src/casuro/signature.ts is missing"],
      [(one) => one.commit("src/middleware.ts", "export {}\n"), "src/middleware.ts must not exist"],
    ]) {
      const { appId } = await fresh();
      const one = await savedApp(appId);
      const base = one.head();
      change(one);
      const answer = await one.send(appId, base);
      expect(answer.why).toContain(why);
      expect(answer.why).toEndWith("then save again.");
    }
  });

  test("values, build output, another repository, and files that are too large", async () => {
    const { appId, one, base } = await fresh();
    for (const path of [".env.local", "app/.env", "node_modules/x/index.js", ".next/a.js"]) {
      one.write(path, "x");
      git(one.dir, "add", "-f", path);
      git(one.dir, "commit", "-q", "-m", path);
      await refusedFor(appId, one, base, `${path} may not be saved`);
      git(one.dir, "reset", "-q", "--hard", base);
    }
    git(one.dir, "update-index", "--add", "--cacheinfo", `160000,${base},vendor`);
    git(one.dir, "commit", "-q", "-m", "submodule");
    await refusedFor(appId, one, base, "vendor is another repository");
    git(one.dir, "reset", "-q", "--hard", base);
    one.commit("public/big.bin", Buffer.alloc(SAVE_LIMITS.fileBytes + 1));
    await refusedFor(appId, one, base, "over 25 MB");
    git(one.dir, "reset", "-q", "--hard", base);
    one.write("app/.env.example", "A=\n");
    git(one.dir, "add", "-f", "app/.env.example");
    git(one.dir, "commit", "-q", "-m", "example");
    expect(await one.send(appId, base)).toMatchObject({ ok: true });
  });
});

describe("restoring", () => {
  test("brings an earlier version's files back on top, keeps every migration, and loses nothing", async () => {
    const { appId } = await create();
    const one = mac();
    const v1 = one.commit("src/a.ts", "first\n", "First");
    await one.send(appId, null, { message: "First list" });
    one.commit("src/b.ts", "b\n");
    one.commit("drizzle/0009_more.sql", "select 1;\n");
    const v2 = one.commit("src/a.ts", "second\n");
    await one.send(appId, v1);
    const answer = await b.call(work.restore, { appId, commit: v1 }, "c-omar");
    expect(answer.ok).toBe(true);
    expect(answer.head).toBe(session().headCommit);
    const end = await savedApp(appId);
    expect(end.head()).toBe(answer.head);
    expect(git(end.dir, "rev-parse", "HEAD~1")).toBe(v2);
    expect(end.read("src/a.ts")).toBe("first\n");
    expect(existsSync(join(end.dir, "src/b.ts"))).toBe(false);
    // The app's databases have run it already.
    expect(end.read("drizzle/0009_more.sql")).toBe("select 1;\n");
    expect(b.rows("microAppCommits").at(-1)).toMatchObject({ message: "Back to: First list", files: ["src/a.ts", "src/b.ts"] });
    // Back again is one more.
    expect(await b.call(work.restore, { appId, commit: v2 }, "c-lena")).toMatchObject({ ok: true });
    expect((await savedApp(appId)).read("src/b.ts")).toBe("b\n");
  });

  test("not of a version the app never had, nor while someone works on it", async () => {
    const { appId } = await create();
    const one = mac();
    const v1 = one.head();
    await one.send(appId, null);
    expect(await b.call(work.restore, { appId, commit: "b".repeat(40) }, "c-lena")).toEqual({ refused: "check", why: "This app has no such version." });
    one.commit("src/a.ts", "a\n");
    await one.send(appId, v1);
    await b.call(work.claim, { appId, device: "m2", deviceName: "Omar's Mac" }, "c-omar");
    expect(await b.call(work.restore, { appId, commit: v1, device: "m1" }, "c-lena")).toMatchObject({ refused: "busy", by: "Omar's Mac" });
    expect(await b.call(work.restore, { appId, commit: v1, device: "m2" }, "c-omar")).toMatchObject({ ok: true });
  });
});

test("publishing from a Mac names the version it holds, and stops when the app has a newer one", async () => {
  const { appId } = await create();
  await b.drain(["microApps/provision:run"]);
  const releases = await import("../apps/web/convex/microApps/releases.ts");
  const one = mac();
  const first = one.head();
  await one.send(appId, null);
  const next = one.commit("src/a.ts", "a\n");
  await one.send(appId, first);
  await expect(b.call(releases.release, { appId, expectedCommit: first }, "c-lena")).rejects.toThrow("newer version than the one you have");
  expect(b.rows("microAppReleases")).toHaveLength(0);
  await b.call(releases.release, { appId, expectedCommit: next }, "c-lena");
  expect(b.rows("microAppReleases")).toMatchObject([{ commit: next }]);
});

test("deleting the app removes every bundle it has, saved or on its way", async () => {
  const { appId } = await create();
  await b.drain(["microApps/provision:run"]);
  const one = mac();
  const first = one.head();
  await one.send(appId, null);
  one.commit("src/a.ts", "a\n");
  await one.send(appId, first);
  const last = one.head();
  one.commit("src/b.ts", "b\n");
  const { putUrl } = await b.call(work.saveUrls, { appId, parent: last, commit: one.head() }, "c-lena");
  await fetch(putUrl, { method: "PUT", body: one.bundle() });
  const left = () => [...cloud.objects.keys()].filter((key) => key.includes(appId));
  expect(left()).toHaveLength(3);
  await b.call(apps.remove, { appId }, "c-lena");
  await b.drain(["microApps/provision:teardown"]);
  expect(left()).toEqual([]);
});
