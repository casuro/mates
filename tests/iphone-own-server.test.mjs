import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { APP_STORE_URL, iphoneAddress, joinedPath, serverLink, signedInLink } from "../apps/web/src/lib/owner-sign-in/iphone.ts";
import { GET } from "../apps/web/src/app/.well-known/mates.json/route.ts";
import { returnTo } from "../apps/web/src/lib/return-to.ts";

// How an own server's web app reaches the iPhone app (lib/owner-sign-in/iphone.ts).

test("the links are the app's own scheme, with the address whole", () => {
  const { scheme } = JSON.parse(readFileSync(new URL("../apps/mobile/app.json", import.meta.url), "utf8")).expo;
  const link = new URL(serverLink("https://mates.example.com:8443"));
  expect([link.protocol, link.host]).toEqual([`${scheme}:`, "server"]);
  expect(serverLink("https://mates.example.com:8443")).toBe("mates://server?url=https%3A%2F%2Fmates.example.com%3A8443");
  expect(new URL(signedInLink("c", "s")).protocol).toBe(`${scheme}:`);
  expect(APP_STORE_URL).toMatch(/^https:\/\/apps\.apple\.com\/app\/id\d+$/);
});

test("only an https address is offered: the one the server was given, else the one the page is at", () => {
  expect(iphoneAddress("https://mates.example.com/", "http://10.0.0.5:3000")).toBe("https://mates.example.com");
  expect(iphoneAddress("http://localhost:3000", "https://mates.tail.example")).toBe("https://mates.tail.example");
  expect(iphoneAddress("http://localhost:3000", "http://localhost:3000")).toBeNull();
  expect(iphoneAddress(undefined, "", "not an address")).toBeNull();
  expect([joinedPath("https://mates.example.com"), joinedPath("http://localhost:3000")]).toEqual(["/join", "/"]);
});

test("the server says that it can send a phone back", async () => {
  const was = process.env.NEXT_PUBLIC_CONVEX_URL, realFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://convex.example.com";
  globalThis.fetch = async () => { throw new Error("no connection"); };
  try {
    expect(await (await GET()).json()).toEqual({ mates: 1, convexUrl: "https://convex.example.com", signIn: "password", browser: true, phone: true });
  } finally {
    globalThis.fetch = realFetch;
    if (was === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL; else process.env.NEXT_PUBLIC_CONVEX_URL = was;
  }
});

test("a sign-in on the way keeps the page the app opened, query and all", () => {
  const page = `/sign-in/mac?${new URLSearchParams({ app: "iphone", challenge: "c".repeat(43), state: "s".repeat(43) })}`;
  expect(returnTo(new URLSearchParams({ return_to: page }))).toBe(page);
});
