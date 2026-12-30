import { afterEach, beforeEach, expect, test } from "bun:test";
import { NextRequest, NextResponse } from "../apps/web/node_modules/next/server.js";
import { callerAddress } from "../apps/web/src/lib/owner-sign-in/address.ts";
import { DEVICE_COOKIE, knownDevice, rememberDevice } from "../apps/web/src/lib/owner-sign-in/device.ts";

const seen = (headers, onRailway, proxied = true) => callerAddress(new Headers(headers), onRailway, proxied);
const behind = (address) => seen({ "x-forwarded-for": address }, false);

test("on Railway, one caller keeps one address whichever proxy passes it on", () => {
  const through = (proxy) => seen({ "x-real-ip": "198.51.100.7", "x-forwarded-for": `198.51.100.7, ${proxy}` }, true);
  expect(through("203.0.113.1")).toBe("198.51.100.7");
  expect(through("203.0.113.2")).toBe("198.51.100.7");
});

test("elsewhere, only what the proxy in front added counts", () => {
  expect(seen({ "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2, 198.51.100.7" }, false)).toBe("198.51.100.7");
  expect(seen({}, false)).toBe("");
});

test("without a proxy the header is the caller's own word, and is not read", () => {
  expect(seen({ "x-forwarded-for": "198.51.100.7", "x-real-ip": "1.1.1.1" }, false, false)).toBe("");
});

test("what is no address counts as none", () => {
  for (const no of ["*", "unknown", "10.0.0", "::1::", "account:x", "[*]:80", "a".repeat(500)]) expect([no, behind(no)]).toEqual([no, ""]);
});

test("a /64 of IPv6 is one address however it is written, and IPv4 in IPv6 is IPv4", () => {
  for (const same of ["2001:db8:1:2::1", "2001:DB8:1:2:ffff:ffff:ffff:ffff", "2001:0db8:0001:0002:0:0:0:9", "[2001:db8:1:2::7]:4711", "2001:db8:1:2::1%eth0"]) expect(behind(same)).toBe("2001:db8:1:2::/64");
  expect(behind("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
  expect(behind("::1")).toBe("0:0:0:0::/64");
  for (const v4 of ["::ffff:198.51.100.7", "::ffff:c633:6407", "198.51.100.7:4711"]) expect(behind(v4)).toBe("198.51.100.7");
});

let was;
beforeEach(() => { was = process.env.FLUE_AGENT_SECRET; process.env.FLUE_AGENT_SECRET = "server-secret"; });
afterEach(() => { if (was === undefined) delete process.env.FLUE_AGENT_SECRET; else process.env.FLUE_AGENT_SECRET = was; });

test("a browser is known for the account it signed in to, and by nothing made up", () => {
  const request = (cookie) => new NextRequest("https://mates.example.com/api/session", cookie ? { headers: { cookie: `${DEVICE_COOKIE}=${cookie}` } } : {});
  const response = NextResponse.json({});
  rememberDevice(response, request(), "Nora@acme.com");
  const cookie = response.cookies.get(DEVICE_COOKIE).value;
  expect(knownDevice(request(cookie), " nora@ACME.com ")).toBe(cookie.split(".")[0]);
  expect(knownDevice(request(cookie), "sam@acme.com")).toBeNull();
  for (const made of [undefined, "x", `${"0".repeat(32)}.${"0".repeat(64)}`, cookie.replace(/^./, (c) => (c === "0" ? "1" : "0"))]) expect(knownDevice(request(made), "nora@acme.com")).toBeNull();
  const again = NextResponse.json({});
  rememberDevice(again, request(cookie), "nora@acme.com");
  expect(again.cookies.get(DEVICE_COOKIE)).toBeUndefined(); // stays as it is
  process.env.FLUE_AGENT_SECRET = "another";
  expect(knownDevice(request(cookie), "nora@acme.com")).toBeNull();
});
