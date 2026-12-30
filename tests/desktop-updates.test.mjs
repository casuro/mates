import { expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const { createUpdates, newer } = createRequire(import.meta.url)("../apps/desktop/electron/updates.cjs");
spyOn(console, "error").mockImplementation(() => {});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** An app of version 0.0.2 whose feed says `out`, with an updater that does as it is told. */
function app(out, more = {}) {
  const did = [], updater = Object.assign(new EventEmitter(), { setFeedURL: (f) => did.push(f.url), checkForUpdates: () => did.push("fetch"), quitAndInstall: () => did.push("install") });
  const it = { out, did, updater, busy: false, asked: 0 };
  it.updates = createUpdates({
    updater, address: "https://x.test/mates", version: "0.0.2", folder: "/Applications/Mates.app", working: () => it.busy, settle: 5, woken: 5,
    windDown: async () => { did.push("wind down"); }, leave: () => did.push("leave"), on: () => {},
    fetch: async () => { it.asked += 1; if (it.out instanceof Error) throw it.out; return Response.json({ currentRelease: it.out, notes: { version: it.out, title: "New" } }); }, ...more,
  });
  it.ready = async () => { await it.updates.check(); updater.emit("update-downloaded"); };
  return it;
}

test("which version comes after which", () => {
  expect([["0.0.10", "0.0.9"], ["1.0.0", "0.9.9"], ["0.0.2", "0.0.2"], ["0.0.1", "0.0.2"], ["latest", "0.0.2"], [undefined, "0.0.2"]].map(([a, b]) => newer(a, b))).toEqual([true, true, false, false, false, false]);
});

test("a newer version is fetched once and offered, and never put in place by itself", async () => {
  const it = app("0.0.3");
  await Promise.all([it.updates.check(), it.updates.check()]);
  expect(it.updates.state()).toEqual({ state: "downloading", version: "0.0.3", notes: { version: "0.0.3", title: "New" } });
  it.updater.emit("update-downloaded");
  await it.updates.check(); await it.updates.check(true); it.updates.look(); await tick(15);
  expect(it.updates.state().state).toBe("ready");
  expect(it.did).toEqual(["https://x.test/mates/feed.json", "fetch"]);
});

test("the same version, or a feed that was pointed back, brings nothing, and who asked is told", async () => {
  for (const out of ["0.0.2", "0.0.1"]) {
    const it = app(out);
    await it.updates.check(); expect(it.updates.state()).toEqual({ state: "none" });
    await it.updates.check(true); expect(it.updates.state()).toEqual({ state: "none", newest: true });
    expect(it.did).toEqual([]);
  }
});

test("a restart tidies up first, waits for the mates at work, and a second press does not", async () => {
  const free = app("0.0.3"); await free.ready(); await free.updates.next(); await free.updates.next();
  expect(free.did.slice(2)).toEqual(["wind down", "install"]);

  const it = app("0.0.3"); await it.ready(); it.busy = true;
  await it.updates.next(); it.updates.look(); await tick(15);
  expect(it.updates.state()).toMatchObject({ state: "ready", waiting: true });
  expect(it.did).toHaveLength(2);
  it.busy = false; it.updates.look(); it.busy = true; it.updates.look(); await tick(15); // the next turn began at once
  expect(it.did).toHaveLength(2);
  it.busy = false; it.updates.look(); await tick(15);
  expect(it.did.slice(2)).toEqual(["wind down", "install"]);

  const now = app("0.0.3"); await now.ready(); now.busy = true;
  await now.updates.next(); await now.updates.next();
  expect(now.did.slice(2)).toEqual(["wind down", "install"]);
});

test("an app that was closed for an update the updater refuses starts again", async () => {
  const it = app("0.0.3"); await it.ready(); await it.updates.next();
  it.updater.emit("error", new Error("no"));
  expect(it.did.at(-1)).toBe("leave");
});

test("offline is told only to who asked, and a failed download the second time", async () => {
  const it = app(new Error("offline"));
  await it.updates.check(); expect(it.updates.state()).toEqual({ state: "none" });
  await it.updates.check(true); expect(it.updates.state()).toEqual({ state: "failed" });
  it.out = "0.0.3";
  await it.updates.next(); it.updater.emit("error", new Error("cut"));
  expect(it.updates.state()).toEqual({ state: "failed", version: "0.0.3" });

  const quiet = app("0.0.3");
  await quiet.updates.check(); quiet.updater.emit("error", new Error("cut")); expect(quiet.updates.state()).toEqual({ state: "none" });
  await quiet.updates.check(); quiet.updater.emit("error", new Error("cut")); expect(quiet.updates.state().state).toBe("failed");
  await quiet.updates.next(); quiet.updater.emit("update-downloaded"); expect(quiet.updates.state().state).toBe("ready");
});

test("opened from the disk image nothing is fetched, and after sleep it looks again", async () => {
  const it = app("0.0.3", { folder: "/Volumes/Mates/Mates.app/Contents/Resources/app.asar" });
  await it.updates.check(true);
  expect(it.updates.state().state).toBe("failed"); expect(it.did).toEqual([]);
  const slept = app("0.0.2"); slept.updates.woke(); await tick(20); expect(slept.asked).toBe(1);
});

test("without an address there are no updates", async () => {
  const none = createUpdates({ address: "" });
  none.start(); none.look(); none.woke(); none.stop(); await none.next();
  expect(none.state()).toBeUndefined();
});
