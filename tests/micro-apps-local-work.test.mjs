import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { localWork } from "./micro-apps-local-work-setup.mjs";

// Work on an app from a Mac and from the cloud at once
// (convex/microApps/localWork.ts): the ways it could be lost, tried one by one.
// More of them in micro-apps-local-work-merge and -checks; the parts they run on in -setup.

const { BUILDER, onBuilderEvent } = await import("../apps/agents/flue/src/app-turns.ts");
const hold = await import("../apps/agents/flue/src/turn-hold.ts");
const glue = await import("../apps/agents/flue/src/glue.ts");
const work = await import("../apps/web/convex/microApps/localWork.ts");
const builder = await import("../apps/web/convex/microApps/builder.ts");
const apps = await import("../apps/web/convex/microApps/apps.ts");
const SECRET = "server-secret";

const { git, clock, create, session, app, mac, saved, savedApp, openSandbox, write, turn, fresh } = localWork();
let b, cloud;
beforeEach(() => {
  ({ b, cloud } = fresh());
});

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
    const until = clock.now + 180_000;
    expect(await claim("m1")).toEqual({ ok: true, until, head: null });
    expect(await claim("m2", "c-omar")).toEqual({ refused: "busy", by: "m1 name", until });
    await expect(hold.holdTurn(sessionId)).rejects.toThrow("m1 name is working on this app.");
    expect(hold.turnHeld(sessionId)).toBe(false);
    expect((await b.call(apps.proxyTarget, { sessionId }, "c-omar")).busyWith).toBe("m1 name");
    // The page may not take the description for a first message either.
    expect(await b.call(apps.takePendingPrompt, { appId }, "c-omar")).toBeNull();
    expect(session().pendingPrompt).toBe("An order list");

    clock.now += 170_000;
    expect(await renew("m1")).toMatchObject({ ok: true, until: clock.now + 180_000 });
    expect(await b.call(work.state, { appId }, "c-omar")).toMatchObject({ claim: { by: "m1 name", device: "m1" } });
    // Someone else's release does nothing.
    await b.call(work.release, { appId, device: "m2" }, "c-omar");
    expect(await claim("m2", "c-omar")).toMatchObject({ refused: "busy" });

    // Closed without a word: it runs out by itself, and the late Mac is told.
    clock.now += 181_000;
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
    clock.now += 200_000;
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
