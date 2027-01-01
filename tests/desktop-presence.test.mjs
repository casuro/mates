import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { createPresence } from "../apps/desktop/electron/presence.cjs";
import { inView } from "../apps/web/convex/mates/push.ts";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

setDefaultTimeout(30_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the server's window for a chat in view is longer than the time between two words for it", () => {
  const now = 10_000_000;
  expect(inView({ ownerInViewAt: now - 2 * 60_000 - 5000 }, now)).toBe(true);
});

describe("what the server is told of the chats in front", () => {
  const make = (over = {}) => {
    const said = [], it = { can: true };
    const presence = createPresence({ beat: 30, idOf: (id) => (id === "mac-only" ? null : `c-${id}`), mark: (id, here) => { if (!it.can) return false; said.push(`${here ? "+" : "-"}${id}`); return Promise.resolve(); }, ...over });
    return { presence, said, it };
  };

  test("said again while it lasts, and not of a mate that is on this Mac alone", async () => {
    const { presence, said } = make();
    presence.chats(["mia", "mac-only"]);
    expect(said).toEqual([]); // the window is behind another app
    presence.front(true);
    await sleep(80);
    expect(said.length).toBeGreaterThan(2);
    expect(new Set(said)).toEqual(new Set(["+c-mia"]));
    await presence.close();
  });

  test("a chat on an iPhone that is connected to this Mac counts wherever the person is, and is not in front here", async () => {
    const { presence, said } = make({ beat: 60_000 });
    presence.away("locked", true);
    presence.onPhone(["mia", "mac-only"]);
    expect(said).toEqual(["+c-mia"]);
    expect(presence.sees("mia")).toBe(false);
    presence.away("locked", false); presence.front(true); presence.chats(["mia"]);
    expect(presence.sees("mia")).toBe(true);
    presence.onPhone([]);
    expect(said).toEqual(["+c-mia"]);
    await presence.close();
    expect(said).toEqual(["+c-mia", "-c-mia"]);
  });

  test("left on another chat, on blur, asleep and locked, once each", async () => {
    const { presence, said } = make({ beat: 60_000 }), step = (act) => { said.length = 0; act(); return [...said]; };
    presence.front(true);
    expect(step(() => presence.chats(["mia"]))).toEqual(["+c-mia"]);
    expect(step(() => presence.chats(["max"]))).toEqual(["-c-mia", "+c-max"]);
    expect(step(() => presence.chats(["max", "mia"]))).toEqual(["+c-mia"]); // two panes
    expect(step(() => presence.chats(["max"]))).toEqual(["-c-mia"]);
    expect(step(() => presence.front(false))).toEqual(["-c-max"]);
    expect(step(() => presence.front(false))).toEqual([]);
    expect(step(() => presence.front(true))).toEqual(["+c-max"]);
    expect(step(() => { presence.away("asleep", true); presence.away("locked", true); })).toEqual(["-c-max"]);
    expect(step(() => presence.away("asleep", false))).toEqual([]); // up again, and still locked
    expect(step(() => presence.away("locked", false))).toEqual(["+c-max"]);
    expect(step(() => void presence.close())).toEqual(["-c-max"]);
  });

  test("a chat shown before there is a connection is told of once there is", () => {
    const { presence, said, it } = make({ beat: 60_000 });
    it.can = false;
    presence.front(true); presence.chats(["mia"]);
    expect(said).toEqual([]);
    it.can = true;
    presence.look(); presence.look();
    expect(said).toEqual(["+c-mia"]);
    void presence.close();
  });

  test("quitting waits until the server has heard it, and not for ever", async () => {
    let heard = false;
    const slow = make({ mark: (_id, here) => (here ? Promise.resolve() : sleep(40).then(() => { heard = true; })) }).presence;
    slow.front(true); slow.chats(["mia"]);
    await slow.close();
    expect(heard).toBe(true);
    const stuck = make({ mark: () => new Promise(() => {}) }).presence;
    stuck.front(true); stuck.chats(["mia"]);
    await stuck.close(20);
  });
});

// The whole way: this Mac's part of the cloud, and the server's own rule for whether the phone rings.
describe("the phone", () => {
  const secrets = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
  let dir, s, cloud, row, presence;
  const rings = () => !inView(row, Date.now());
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-presence-")); s = standIn(); row = {};
    s.does = (name) => { if (name === "mates/index:markOwnerSeen") row.ownerInViewAt = Date.now(); if (name === "mates/index:markOwnerLeft") delete row.ownerInViewAt; return null; };
    cloud = createCloud({ dir, secrets, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, locale: "en-GB", openLink: (url) => s.opened.push(url), notify: () => {}, on: {} });
    presence = createPresence({ beat: 40, mark: (id, here) => cloud.inView(id, here), idOf: (id) => id });
    cloud.start();
    const done = cloud.signIn();
    await until(() => s.opened.length, "the browser");
    cloud.openUrl(s.back());
    await done;
    await until(() => cloud.state().link === "ready");
  });
  afterEach(async () => { await presence.close(); await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test("stays quiet for as long as the chat is in front", async () => {
    presence.front(true); presence.chats(["m1"]);
    await until(() => !rings());
    row.ownerInViewAt -= 200_000; // that long ago
    expect(rings()).toBe(true);
    await until(() => !rings(), "the next word");
  });

  test("rings again the moment the person is gone", async () => {
    presence.front(true); presence.chats(["m1"]);
    await until(() => !rings());
    presence.front(false);
    await until(rings);
  });

  test("a chat that is only read says nothing of the person", async () => {
    await cloud.chat("m1");
    await sleep(30);
    expect(rings()).toBe(true);
  });
});
