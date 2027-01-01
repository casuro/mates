import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { LIMITS } from "../apps/web/convex/lib/mateChannels.ts";
import { mateLink, screenFor } from "../apps/mobile/src/lib/deep-links.ts";
import { MATE_CHARACTERS } from "../apps/mobile/src/lib/mate-look.ts";
import { inOrder, KEY, MAC_NEED_MS, mayTalk, MOST, readSnapshot, snapshotOf, VERSION, WORK_MS } from "../apps/mobile/src/widgets/snapshot.ts";

// What the iPhone's widgets are told, and what their links may do.

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const key = "6f1f0c52-3c1e-4a44-9a51-0d7f6a1f2b3c";
const mate = (id, more = {}) => ({ id, name: id, shape: "koala", at: null, ...more });
const make = (mates, { was = null, now = NOW, place = "cloud", account = "org1" } = {}) => snapshotOf({ place, account, mates }, was, now, () => key);
const ids = (snapshot) => snapshot.mates.map((one) => one.id);
const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("who needs the person comes first, then who works, then who was last talked to", () => {
  const mates = [mate("old", { at: NOW - 9 * MIN }), mate("new", { at: NOW - MIN }), mate("never"), mate("works", { workingAt: "now" }), mate("needs", { needs: NOW + MIN })];
  const snapshot = make(mates);
  expect(ids(snapshot)).toEqual(["needs", "works", "new", "old", "never"]);
  // Later the same mates are in another order, without another snapshot.
  expect(inOrder(snapshot.mates, NOW + WORK_MS + 1).map((one) => one.id)).toEqual(["new", "old", "needs", "works", "never"]);
});

test("names and states are all it holds", () => {
  const snapshot = make([mate("a", { instructions: "secret", doing: "secret", last: { text: "secret" }, name: "  Mila\n the  first " })]);
  expect(JSON.stringify(snapshot)).not.toContain("secret");
  expect(snapshot).toEqual({ v: VERSION, place: "cloud", account: "org1", talks: true, key, mates: [{ id: "a", name: "Mila the first", face: "koala", at: null }] });
  expect(make([mate("a")], { place: "mac" }).talks).toBe(false);
});

test("it stays small, whoever is left out matters least, and no id is one a link could not carry", () => {
  const many = Array.from({ length: 100 }, (_, i) => mate(`m${i}`, { at: NOW - i, name: "😀".repeat(100) }));
  const snapshot = make([...many, mate("last", { needs: NOW + 1 }), mate("../x"), mate("a?talk=1"), mate("")]);
  expect(snapshot.mates.length).toBe(MOST);
  expect(ids(snapshot).slice(0, 2)).toEqual(["last", "m0"]);
  expect(snapshot.mates[1].name).toBe("😀".repeat(40));
  expect(ids(snapshot).some((id) => /\W/.test(id))).toBe(false);
});

test("working runs out, and is not news every time it is looked at", () => {
  const first = make([mate("a", { workingAt: "now" })]);
  expect(first.mates[0].workUntil).toBe(NOW + WORK_MS);
  expect(make([mate("a", { workingAt: "now" })], { was: first, now: NOW + MIN })).toEqual(first);
  expect(make([mate("a", { workingAt: "now" })], { was: first, now: NOW + 6 * MIN }).mates[0].workUntil).toBe(NOW + 6 * MIN + WORK_MS);
  // Seen a while ago, its chat closed since.
  expect(make([mate("a", { workingAt: NOW - 4 * MIN })]).mates[0].workUntil).toBe(NOW - 4 * MIN + WORK_MS);
  expect(make([mate("a", { workingAt: NOW - WORK_MS })]).mates[0].workUntil).toBeUndefined();
});

test("what a push said while the app was away holds: the mate replied, and is done", () => {
  const was = make([mate("a", { at: NOW - 9 * MIN, workingAt: NOW - 5 * MIN })]);
  const pushed = { ...was, mates: [{ ...was.mates[0], at: NOW - MIN, workUntil: undefined }] };
  const [after] = make([mate("a", { at: NOW - 9 * MIN, workingAt: NOW - 5 * MIN })], { was: pushed }).mates;
  expect([after.at, after.workUntil]).toEqual([NOW - MIN, undefined]);
  // The app knows who waits: an answered request goes.
  const asked = { ...was, mates: [{ ...was.mates[0], needsUntil: NOW + 99 * MIN }] };
  expect(make([mate("a")], { was: asked }).mates[0].needsUntil).toBeUndefined();
});

test("a request lasts until it runs out, and one on a Mac for some hours", () => {
  expect(make([mate("a", { needs: NOW + 5 })]).mates[0].needsUntil).toBe(NOW + 5);
  expect(make([mate("a", { needs: NOW - 5 })]).mates[0].needsUntil).toBeUndefined();
  const mac = make([mate("a", { needs: "open" })], { place: "mac" });
  expect(mac.mates[0].needsUntil).toBe(NOW + MAC_NEED_MS);
  expect(make([mate("a", { needs: "open" })], { place: "mac", was: mac, now: NOW + MIN })).toEqual(mac);
});

test("another account has another key, and nothing of the one before", () => {
  const was = { ...make([mate("a", { at: NOW })]), key: "before" };
  expect(make([mate("a")], { was }).key).toBe("before");
  const other = make([mate("a")], { was, account: "org2" });
  expect([other.key, other.mates[0].at]).toEqual([key, null]);
  expect(make([mate("a")], { was, place: "server" }).key).toBe(key);
});

test("only a snapshot of this version is read", () => {
  const snapshot = make([mate("a")]);
  expect(readSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
  for (const kept of [null, "", "null", "{", "[]", "1", JSON.stringify({ ...snapshot, v: VERSION + 1 }), JSON.stringify({ v: VERSION })]) expect(readSnapshot(kept)).toBeNull();
});

test("a link names a mate, and nothing but an id", () => {
  expect(mateLink("mates://mate/k57abc")).toEqual({ mateId: "k57abc", talk: false, key: null });
  expect(mateLink(`mates://mate/k57-a_c/?talk=1&key=${key}`)).toEqual({ mateId: "k57-a_c", talk: true, key });
  expect(mateLink("mates://mate/a?talk=true").talk).toBe(false);
  for (const url of ["mates://mate", "mates://mate/", "mates://mate/a/b", "mates://mate/..%2Faccount", "mates://mate/a b", `mates://mate/${"a".repeat(65)}`, "https://mate/a", "mates://mac?a=1", "/mate/a"])
    expect(mateLink(url)).toBeNull();
  // The router never gets one: it would open a chat of any id.
  for (const url of ["mates://mate", "mates://mate/a", "mates://mate/a/b?talk=1", "MATES://MATE/%00"]) expect(screenFor(url)).toBe("/");
  expect(screenFor("mates://mates/a")).toBe("mates://mates/a");
});

test("only the widgets' own link starts a call", () => {
  const snapshot = make([mate("a")]);
  const from = (query) => mateLink(`mates://mate/a${query}`);
  expect(mayTalk(from(`?talk=1&key=${key}`), snapshot)).toBe(true);
  for (const query of ["", "?talk=1", "?talk=1&key=", `?key=${key}`, `?talk=1&key=${key.toUpperCase()}`, `?talk=1&key=${key}x`, "?talk=1&key=undefined"]) expect(mayTalk(from(query), snapshot)).toBe(false);
  // Signed out, on a Mac, or with a key that could be guessed.
  expect(mayTalk(from(`?talk=1&key=${key}`), null)).toBe(false);
  expect(mayTalk(from(`?talk=1&key=${key}`), { ...snapshot, talks: false })).toBe(false);
  expect(mayTalk(from("?talk=1&key="), { ...snapshot, key: "" })).toBe(false);
});

test("the widgets and the notification extension read what the app writes", () => {
  const widget = file("apps/mobile/targets/widgets/Snapshot.swift");
  const news = file("apps/mobile/targets/notification-service/WidgetNews.swift");
  expect(widget).toContain(`forKey: "${KEY}"`);
  expect(widget).toContain(`snapshot.v == ${VERSION}`);
  expect(news).toContain(`key = "${KEY}"`);
  expect(news).toContain(`snapshot["v"] as? Int == ${VERSION}`);
  const config = file("apps/mobile/targets/widgets/expo-target.config.js");
  for (const { id } of MATE_CHARACTERS) expect(config).toContain(`"${id}"`);
});

test("the notification extension knows a request by the server's words", () => {
  const news = file("apps/mobile/targets/notification-service/WidgetNews.swift");
  const server = file("apps/web/convex/mates/outsideRing.ts");
  expect(news).toContain('body == "Needs your approval."');
  expect(server).toContain('plain: "Needs your approval."');
  expect(news).toContain('hasPrefix("Needs your approval to send ")');
  expect(server).toContain("body: `Needs your approval to send ${");
  expect(LIMITS.APPROVAL_TTL_MS).toBe(24 * 60 * 60 * 1000);
});

test("the App Group is named after the app's id", () => {
  const { ios } = JSON.parse(file("apps/mobile/app.json")).expo;
  expect(ios.entitlements["com.apple.security.application-groups"]).toEqual([`group.${ios.bundleIdentifier}`]);
});
