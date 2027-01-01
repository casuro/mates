// The QR code the Mac app shows and the iPhone app reads (apps/web/src/lib/phone-link/protocol.ts).

import { expect, test } from "bun:test";
import fs from "node:fs";
import { inviteUrl, readInvite } from "../apps/web/src/lib/phone-link/protocol.ts";

const invite = { name: "Noor’s Mac & more", hosts: ["noors-mac.local", "192.168.1.20", "100.101.2.3"], port: 47821, key: "k".repeat(43), code: "c".repeat(22) };

test("what the Mac writes, the phone reads", () => {
  expect(readInvite(inviteUrl(invite))).toEqual(invite);
  expect(readInvite(` ${inviteUrl(invite, "other")}\n`)).toEqual(invite);
});

test("anything else is no invitation", () => {
  const url = (more) => inviteUrl({ ...invite, ...more });
  for (const text of ["", "https://example.com", "mates://server?url=https://x.test", "mates://mac", "mates://mac?n=%", url({ hosts: [] }), url({ hosts: ["a.test/path"] }), url({ hosts: ["me@a.test"] }), url({ hosts: ["a.test:80"] }), url({ port: 0 }), url({ port: 70000 }), url({ key: "short" }), url({ code: "short" }), url({ hosts: Array(9).fill("a.test") })]) expect(readInvite(text)).toBeNull();
});

test("the files both apps read import nothing but each other", () => {
  const dir = new URL("../apps/web/src/lib/phone-link/", import.meta.url);
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".ts"))) for (const [, from] of fs.readFileSync(new URL(file, dir), "utf8").matchAll(/^import (?!type).*from "(.*)"/gm)) expect(from).toMatch(/^\.\/[\w-]+$/);
});
