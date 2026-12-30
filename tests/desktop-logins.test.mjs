import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogins } from "../apps/desktop/electron/logins.cjs";

let dir, file, open;
const secrets = { available: () => open, encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (k) => { if (!k.startsWith("locked:")) throw new Error("no"); return Buffer.from(k.slice(7), "base64").toString(); } };
const start = () => createLogins({ file, secrets });
beforeEach(() => { open = true; dir = fs.mkdtempSync(path.join(os.tmpdir(), "logins-")); file = path.join(dir, "logins"); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const one = { site: "shop.example", username: "sam", password: "right-horse-7" };

test("kept over a restart, encrypted, and the list has no password", () => {
  start().save(one);
  const text = fs.readFileSync(file, "utf8");
  for (const word of ["shop.example", "sam", one.password]) expect(text).not.toContain(word);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(start().list()).toEqual([{ site: "shop.example", username: "sam" }]);
  expect(start().get("shop.example")).toEqual({ username: "sam", password: one.password });
});
test("one for each site, the exact host; the last one saved wins; removed is gone", () => {
  const l = start();
  l.save(one); l.save({ ...one, site: "a.example" }); l.save({ ...one, username: "ann" });
  expect(l.list()).toEqual([{ site: "a.example", username: "sam" }, { site: "shop.example", username: "ann" }]);
  for (const site of ["www.shop.example", "example", "constructor", "__proto__", null]) expect(l.get(site)).toBeNull();
  l.remove("shop.example"); l.remove("shop.example");
  expect(start().list()).toEqual([{ site: "a.example", username: "sam" }]);
});
test("cookies are beside the logins, and written only when they differ", () => {
  const l = start(), cookies = [{ url: "https://shop.example/", name: "a", value: "1" }];
  l.save(one); l.saveCookies(cookies);
  const at = fs.statSync(file).ino;
  l.saveCookies(structuredClone(cookies));
  expect(fs.statSync(file).ino).toBe(at);
  expect([start().cookies(), start().list().length]).toEqual([cookies, 1]);
});
test("without the Keychain nothing is kept, and what was kept is left alone", () => {
  start().save(one);
  const was = fs.readFileSync(file, "utf8");
  open = false;
  const l = start();
  expect([l.available(), l.list(), l.get("shop.example")]).toEqual([false, [], null]);
  expect(() => l.save(one)).toThrow("Keychain");
  l.saveCookies([{ name: "a" }]);
  expect(fs.readFileSync(file, "utf8")).toBe(was);
  open = true;
  expect(l.list().length).toBe(1); // opened later
});
test("a file that cannot be read is put aside, never written over", () => {
  fs.writeFileSync(file, "nonsense");
  const l = start();
  expect(l.list()).toEqual([]);
  l.save(one);
  const aside = fs.readdirSync(dir).find((n) => n.includes("unreadable"));
  expect(fs.readFileSync(path.join(dir, aside), "utf8")).toBe("nonsense");
});
test("a file that opens to something else is put aside too", () => {
  fs.writeFileSync(file, secrets.encrypt('{"logins":null}'));
  const l = start();
  expect([l.get("shop.example"), l.cookies()]).toEqual([null, []]);
  expect(fs.readdirSync(dir).some((n) => n.includes("unreadable"))).toBe(true);
});
