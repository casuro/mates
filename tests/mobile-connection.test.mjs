import { expect, test } from "bun:test";
import { createConnections, readConnection, samePlace } from "../apps/mobile/src/lib/connection-core.ts";
import { screenFor } from "../apps/mobile/src/lib/deep-links.ts";

// Where the iPhone app is connected: what an update finds, moving from one place to another, and the links that open the app.

const cloud = { kind: "cloud" };
const server = { kind: "server", key: "own https://convex.a.test", name: "Acme", appUrl: "https://a.test", convexUrl: "https://convex.a.test", browser: true };
const other = { ...server, key: "own https://convex.b.test", name: "Other", appUrl: "https://b.test", convexUrl: "https://convex.b.test" };
const mac = { kind: "mac", name: "Studio", hosts: ["studio.local", "192.168.1.4"], port: 47821, key: "k".repeat(43) };

function make({ kept = null, hadCloud = false, ...more } = {}) {
  const phone = { kept, locked: false };
  const c = createConnections({
    read: () => { if (phone.locked) throw new Error("locked"); return phone.kept; },
    write: async (text) => { phone.kept = text; },
    hadCloud: () => hadCloud,
    ...more,
  });
  return { c, phone };
}

test("a new phone is known to be nowhere at once", () => {
  const { c } = make();
  c.load();
  expect(c.state()).toEqual({ loaded: true, connection: null });
});

test("somebody signed in before there was a choice stays in Mates Cloud, and nothing shows until that is known", () => {
  const { c, phone } = make({ hadCloud: true });
  c.load();
  expect([c.asking(), c.state().loaded]).toEqual([true, false]);
  c.settle(true);
  expect(c.state()).toEqual({ loaded: true, connection: cloud });
  expect(JSON.parse(phone.kept)).toEqual(cloud);
  c.settle(false); // later news is not an answer
  expect(c.state().connection).toEqual(cloud);
});

test("a sign-in that is over gives the choice, and is asked again until somebody chose", () => {
  const { c, phone } = make({ hadCloud: true });
  c.load();
  c.settle(false);
  expect(c.state()).toEqual({ loaded: true, connection: null });
  expect(phone.kept).toBeNull();
});

test("after leaving, a sign-in that could not be ended does not bring the phone back", async () => {
  const { c, phone } = make({ kept: JSON.stringify(cloud), hadCloud: true });
  c.load();
  await c.disconnect();
  const again = make({ kept: phone.kept, hadCloud: true }).c;
  again.load();
  expect([again.asking(), again.state()]).toEqual([false, { loaded: true, connection: null }]);
});

test("a locked phone is read again, not taken for a new one", () => {
  const { c, phone } = make({ kept: JSON.stringify(server) });
  phone.locked = true;
  c.load();
  expect(c.state().loaded).toBe(false);
  phone.locked = false;
  c.load();
  expect(c.state().connection).toEqual(server);
});

test("another place is entered only after the old one was cleaned, in order, and through none", async () => {
  const { c } = make({ kept: JSON.stringify(server) });
  c.load();
  const seen = [];
  c.subscribe(() => seen.push(c.state().connection?.name ?? null));
  c.onDisconnect(async (was) => { await Promise.resolve(); seen.push(`one ${was.name} ${c.state().connection.name}`); });
  c.onDisconnect(() => { throw new Error("no"); });
  c.onDisconnect((was) => void seen.push(`two ${was.name}`));
  await c.connect(mac, () => void seen.push("open"));
  expect(seen).toEqual(["one Acme Acme", "two Acme", null, "open", "Studio"]);
});

test("the same place again cleans nothing", async () => {
  const { c, phone } = make({ kept: JSON.stringify(mac) });
  c.load();
  c.onDisconnect(() => { throw new Error("must not run"); });
  let cleaned = false;
  c.onDisconnect(() => { cleaned = true; });
  await c.connect({ ...mac, hosts: ["10.0.0.2"] });
  expect(cleaned).toBe(false);
  expect(JSON.parse(phone.kept).hosts).toEqual(["10.0.0.2"]);
});

test("a cleaner that never ends is not waited for", async () => {
  const { c } = make({ kept: JSON.stringify(cloud), patience: 5 });
  c.load();
  c.onDisconnect(() => new Promise(() => {}));
  await c.disconnect();
  expect(c.state().connection).toBeNull();
});

test("what opens a place could not be kept: the phone is nowhere, and can go on", async () => {
  const { c } = make({ kept: JSON.stringify(server) });
  c.load();
  await expect(c.connect(other, () => { throw new Error("full"); })).rejects.toThrow("full");
  expect(c.state().connection).toBeNull();
  await c.connect(other);
  expect(c.state().connection).toEqual(other);
});

test("only what is whole is read back", () => {
  for (const place of [cloud, server, mac]) expect(readConnection(JSON.stringify(place))).toEqual(place);
  for (const kept of ["", "null", "{}", '{"kind":"server","name":"x"}', '{"kind":"mac"}']) expect(readConnection(kept)).toBeNull();
  expect(samePlace(server, { ...server, name: "New name" })).toBe(true);
  expect(samePlace(server, other)).toBe(false);
  expect(samePlace(null, cloud)).toBe(false);
});

test("the app's links open the screen each is for, and others are left alone", () => {
  expect(screenFor("mates://server?url=https%3A%2F%2Fmates.acme.test")).toBe("/use-server?url=https%3A%2F%2Fmates.acme.test");
  expect(screenFor("mates://server")).toBe("/use-server");
  const invite = "mates://mac?n=Studio&h=studio.local&p=47821&k=a&c=b";
  expect(new URLSearchParams(screenFor(invite).split("?")[1]).get("invite")).toBe(invite);
  expect(screenFor("mates://signed-in?code=secret&state=x")).toBe("/");
  for (const path of ["/", "/mate/abc", "https://server/?url=x", "mates://servers?url=x", "mates:///account"]) expect(screenFor(path)).toBe(path);
});
