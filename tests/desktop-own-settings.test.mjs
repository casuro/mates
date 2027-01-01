// Settings on a server of the person's own: the pages listed are the web app's, each is read here from this edition's own
// functions (apps/web/convex) as its one owner, and a page that is not listed cannot be asked for.

import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getFunctionName } from "../apps/desktop/node_modules/convex/dist/esm/server/index.js";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { ensure } from "../apps/web/convex/ownerHome.ts";
import { SETTINGS_PAGES } from "../apps/web/src/lib/settings-pages.ts";
import { rules, until } from "./desktop-cloud-server.mjs";
import { backend } from "./events-reads-db.mjs";

setDefaultTimeout(30_000);
// The list of pages has their icons, which ask the window about motion as they load.
const had = globalThis.window;
globalThis.window ??= { matchMedia: () => ({ matches: false }) };
const { pagesFor } = await import("../apps/desktop/src/settings/pages.ts");
if (had === undefined) delete globalThis.window;
const secrets = { encrypt: (t) => t, decrypt: (t) => t };
const said = (body, status = 200) => new Response(JSON.stringify(body), { status });
let dir, cloud, world, news, failures, line, printed;

/** The functions of this edition, over the tables in `world`. One that is not there fails in the server's words, as an unknown one does. */
async function run(fn, args, kind) {
  const name = getFunctionName(fn), [file, one] = name.split(":"), at = new URL(`../apps/web/convex/${file}.ts`, import.meta.url);
  const found = fs.existsSync(at) ? (await import(at.pathname))[one] : undefined;
  if (!found) throw new Error(`[CONVEX] Could not find public function for '${name}'`);
  if (!found.isPublic) throw new Error(`${name} is not public`);
  return found._handler(kind === "action" ? world.action : world.execution(), args);
}
class ConvexClient {
  constructor() { this.subs = new Set(); line = this; }
  setAuth(token, onChange) { this.auth = token({ forceRefreshToken: false }).then((t) => onChange(Boolean(t))); }
  subscribeToConnectionState(cb) { setTimeout(() => cb({ isWebSocketConnected: true }), 1); return () => {}; }
  onUpdate(fn, args, cb, failed) {
    const sub = { name: getFunctionName(fn), send: async () => { await this.auth; try { const value = await run(fn, args); if (this.subs.has(sub)) cb(value); } catch (e) { failures.push(`${sub.name}: ${e.message}`); if (this.subs.has(sub)) failed(e); } } };
    this.subs.add(sub);
    void sub.send();
    return () => this.subs.delete(sub);
  }
  async query(fn, args) { await this.auth; try { return await run(fn, args); } catch (e) { failures.push(`${getFunctionName(fn)}: ${e.message}`); throw e; } }
  async mutation(fn, args) { await this.auth; const value = await run(fn, args, "mutation"); this.changed(); return value; }
  async action(fn, args) { await this.auth; const value = await run(fn, args, "action"); this.changed(); return value; }
  /** What was written is told to whoever follows it, as Convex does. */
  changed() { for (const sub of this.subs) void sub.send(); }
  async close() { this.subs.clear(); }
}

const NAMES = ["OWNER_NAME", "OWNER_EMAIL", "SERVER_PASSWORD_HASH", "NEXT_PUBLIC_BASE_APP_URL"];
let kept;
beforeEach(async () => {
  kept = NAMES.map((name) => process.env[name]);
  for (const name of NAMES) delete process.env[name];
  process.env.NEXT_PUBLIC_BASE_APP_URL = "https://mates.example.com";
  process.env.SERVER_PASSWORD_HASH = `pbkdf2-sha256:1000:00ff:${"0".repeat(64)}`; // what makes its admin without a one-time password
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-own-settings-")); news = []; failures = [];
  printed = ["log", "warn", "error"].map((n) => spyOn(console, n).mockImplementation(() => {}));
  world = backend({}, { identity: { subject: "owner", email: "owner@mates.example.com", emailVerified: true } });
  const fetch = async (url) => String(url).endsWith("/.well-known/mates.json") ? said({ mates: 1, name: null, convexUrl: "https://convex.own.test/", signIn: "password" })
    : String(url).endsWith("/api/session") ? said({ session: "session-1", token: "token-1", expiresAt: Date.now() + 3_600_000, user: { id: "owner", firstName: "Owner", email: "owner@mates.example.com" } }) : said({}, 404);
  cloud = createCloud({ dir, secrets, clients: { ...rules, ConvexClient }, fetch, settle: 10, openLink() {}, on: { settings: (n) => news.push(n) } });
  cloud.start();
});
afterEach(async () => {
  await cloud.close();
  for (const spy of printed) spy.mockRestore();
  NAMES.forEach((name, i) => { if (kept[i] === undefined) delete process.env[name]; else process.env[name] = kept[i]; });
  fs.rmSync(dir, { recursive: true, force: true });
});
const signIn = () => cloud.useServer("mates.example.com", { email: "owner@mates.example.com", password: "the server's password" });
const home = () => ensure._handler(world.execution(), {});
/** The pages of the server, as the window lists them (Settings.tsx). */
const listed = () => { const { account, server, outside } = cloud.state(); return pagesFor({ cloud: Boolean(account), admin: Boolean(account?.admin), agents: Boolean(outside), wingmate: false, own: server.own }).filter((p) => p.group !== "app").map((p) => p.id); };

/** Its people, how they sign in, and its address for their iPhones are kept in the web app. The app's own iPhone page is about this Mac. */
const HERE = SETTINGS_PAGES.map((p) => p.id).filter((id) => !["members", "sign-in", "iphone"].includes(id));

test("the owner's Settings lists the web app's other pages, and every one of them opens", async () => {
  await home();
  await signIn();
  await until(() => cloud.state().account?.admin && cloud.state().outside, "the owner's role");
  expect(listed()).toEqual(HERE);
  for (const page of listed()) expect([page, await cloud.settings.get(page)]).toEqual([page, expect.anything()]);
  expect((await cloud.settings.get("usage")).days.length).toBeGreaterThan(89);
  expect(await cloud.settings.get("usage")).toMatchObject({ used: null, saved: null });
  expect((await cloud.settings.get("org-usage")).wallets).toBeNull();
  // What these pages read a part at a time.
  expect(await cloud.settings.calls({ mine: true, days: 90 })).toEqual({ rows: [], cursor: null });
  expect(await cloud.settings.spent(30)).toMatchObject({ total: 0, people: [], mates: [] });
  expect((await cloud.settings.channels()).rows).toBeArray();
  expect((await cloud.settings.log()).rows).toBeArray();
  expect(news.filter((n) => n.error)).toEqual([]);
  expect(failures).toEqual([]);
});

test("a page this server does not have is neither asked for nor opened on the web", async () => {
  await home();
  await signIn();
  await until(() => cloud.state().account?.admin, "the owner's role");
  for (const page of ["members", "billing"]) { expect(listed()).not.toContain(page); await expect(cloud.settings.get(page)).rejects.toThrow("There is no such page."); }
  expect(await cloud.usage.refresh()).toEqual([]); // and no row of credits in the bottom bar
  expect(failures).toEqual([]);
});

test("an organization made after the sign-in brings the owner's role and pages, without a restart", async () => {
  await signIn();
  await until(() => cloud.state().account?.blocked, "the account without an organization");
  expect(listed()).not.toContain("org-usage");
  await expect(cloud.settings.get("org-usage")).rejects.toThrow("no organization yet");
  await home();
  line.changed();
  await until(() => cloud.state().account?.admin && cloud.state().outside, "the owner's role");
  expect(listed()).toEqual(HERE);
  for (const page of listed()) expect([page, await cloud.settings.get(page)]).toEqual([page, expect.anything()]);
});
