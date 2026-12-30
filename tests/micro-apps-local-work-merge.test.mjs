import { beforeEach, describe, expect, test } from "bun:test";
import { localWork } from "./micro-apps-local-work-setup.mjs";

// Versions of an app from a Mac and from the cloud that meet (convex/microApps/localWork.ts): both are kept.

const project = await import("../apps/agents/flue/src/sandboxes/app-project.ts");
const { VersionConflict } = await import("../apps/agents/flue/src/sandboxes/app-version.ts");
const hold = await import("../apps/agents/flue/src/turn-hold.ts");
const work = await import("../apps/web/convex/microApps/localWork.ts");

const { git, clock, flueJobs, create, session, app, copyStarter, mac, saved, savedApp, inHistory, sandbox, openSandbox, write, read, turn, fresh } = localWork();
let b, cloud;
beforeEach(() => {
  ({ b, cloud } = fresh());
});

describe("work that could be lost", () => {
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
    clock.now += 4 * 60_000;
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
});
