import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConvexError } from "../apps/desktop/node_modules/convex/dist/esm/values/index.js";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

// Deleting a Mates Cloud account from the Mac app, against a stand-in server. What the real one deletes and refuses: account-deletion.test.mjs.

setDefaultTimeout(30_000);
const CHECK = "core/users/deletion:check", secrets = { encrypt: (t) => t, decrypt: (t) => t };
let dir, s, cloud, asked, answer;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-delete-"));
  s = standIn(); asked = [];
  answer = () => Response.json({ ok: true });
  s.db[CHECK] = { blocked: null, removes: [{ name: "Lee and Sons" }], leaves: ["Bakery"] };
  const fetch = async (input, init) => { if (!String(input).endsWith("/api/account/delete")) return s.fetch(input, init); asked.push([String(input), init.method, init.headers.Authorization]); return answer(); };
  cloud = createCloud({ dir, secrets, server: SERVER, clients: s.clients, fetch, settle: 10, openLink: (url) => s.opened.push(url) });
  cloud.start();
  const done = cloud.signIn();
  await until(() => s.opened.length);
  cloud.openUrl(s.back());
  await done;
  await until(() => cloud.state().mates.length);
});
afterEach(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("what goes is said first, and afterwards nothing of it is left here", async () => {
  expect(await cloud.accountDeletion()).toEqual({ blocked: null, removes: ["Lee and Sons"], leaves: ["Bakery"] });
  expect(asked).toEqual([]);
  await cloud.deleteAccount();
  expect(asked).toEqual([[`${SERVER.appUrl}/api/account/delete`, "POST", expect.stringMatching(/^Bearer h\./)]]);
  expect(cloud.state()).toMatchObject({ mates: [], account: null, link: "signed-out" });
  expect(s.alive).toBe(false);
  expect(["last.json", "chats"].filter((n) => fs.existsSync(path.join(dir, n)))).toEqual([]);
});

test("a refusal is the server's own sentence, and everything stays", async () => {
  s.db[CHECK] = { blocked: "Lee and Sons has a paid plan. Cancel it before deleting your account.", removes: [{ name: "Lee and Sons" }], leaves: [] };
  expect((await cloud.accountDeletion()).blocked).toContain("has a paid plan");
  answer = () => Response.json({ error: "You're the only owner of Bakery. Make someone else an owner there first." }, { status: 409 });
  await expect(cloud.deleteAccount()).rejects.toThrow("You're the only owner of Bakery");
  expect(cloud.state().mates).toHaveLength(2);
  expect(s.alive).toBe(true);
});

test("an answer that is not the server's yes deletes nothing here", async () => {
  for (const said of [() => new Response("<html>Sign in to the Wi-Fi</html>"), () => new Response("", { status: 502 }), () => { throw new TypeError("no connection"); }]) {
    answer = said;
    await expect(cloud.deleteAccount()).rejects.toThrow("Check your connection");
  }
  expect(cloud.state().mates).toHaveLength(2);
  s.db[CHECK] = () => { throw new ConvexError("User not found."); };
  await expect(cloud.accountDeletion()).rejects.toThrow("User not found.");
});
