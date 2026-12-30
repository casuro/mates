import { afterAll, expect, mock, test } from "bun:test";

// A token for Convex is kept for a session, to save asking for one on every
// read of a conversation. It is that session's only, and is not used once the
// session is over, however long it would still be good.

const SIGN_IN = "../apps/web/src/lib/owner-sign-in/server.ts";
const real = { ...(await import(SIGN_IN)) };
let signedIn = null;
const asked = [];
mock.module(SIGN_IN, () => ({
  ...real,
  auth: async () => (signedIn ? { userId: signedIn, sessionId: `session of ${signedIn}`, getToken: async () => (asked.push(signedIn), `token of ${signedIn}`) } : { userId: null, sessionId: null }),
}));
const { convexAsCaller } = await import("../apps/web/src/lib/flue/proxy.ts");
const url = process.env.NEXT_PUBLIC_CONVEX_URL;
process.env.NEXT_PUBLIC_CONVEX_URL = "https://convex.example.com";
afterAll(() => {
  mock.module(SIGN_IN, () => real);
  if (url === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = url;
});

test("a kept token is its session's own, and ends with it", async () => {
  const tokenFor = async (person) => ((signedIn = person), (await convexAsCaller())?.auth ?? null);
  expect(await tokenFor("alice")).toBe("token of alice");
  expect(await tokenFor("alice")).toBe("token of alice");
  expect(asked).toEqual(["alice"]);
  expect(await tokenFor("bob")).toBe("token of bob");
  expect(await tokenFor(null)).toBeNull();
});
