// Plivo as a mate's phone carrier (convex/lib/plivo.ts, lib/phoneCarrier.ts):
// what is asked of Plivo's API to find, rent and give back a number, run
// against a fake fetch, and which carrier new numbers come from.
import { test, expect, beforeEach, afterAll } from "bun:test";
import { buyNumber, releaseNumber, searchNumbers } from "../apps/web/convex/lib/plivo.ts";
import { carrierConfigured, currentCarrier } from "../apps/web/convex/lib/phoneCarrier.ts";

const realFetch = globalThis.fetch;
const saved = { ...process.env };
let calls;
let replies;

beforeEach(() => {
  Object.assign(process.env, { PLIVO_AUTH_ID: "MA_TEST", PLIVO_AUTH_TOKEN: "secret", PLIVO_INBOUND_TRUNK_ID: "trunk_in" });
  calls = [];
  replies = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization });
    const [status, body] = replies.shift() ?? [200, {}];
    return new Response(body === undefined ? "" : JSON.stringify(body), { status });
  };
});

afterAll(() => {
  globalThis.fetch = realFetch;
  process.env = saved;
});

test("a search asks for US local voice numbers in the area code and drops ones that need papers", async () => {
  replies.push([
    200,
    {
      objects: [
        { number: "14155550186", city: "SAN FRANCISCO", voice_enabled: true, restriction: null },
        { number: "14155550187", city: null, rate_center: "SNFC CNTRL", voice_enabled: true, restriction: null },
        { number: "14155550188", city: "SAN FRANCISCO", voice_enabled: true, restriction: "city-address" },
        { number: "14155550189", city: "SAN FRANCISCO", voice_enabled: false },
        { number: "16505550100", city: "PALO ALTO", voice_enabled: true },
      ],
    },
  ]);
  expect(await searchNumbers("415", 5)).toEqual([
    { phoneNumber: "+14155550186", locality: "San Francisco", region: null, nearby: false },
    { phoneNumber: "+14155550187", locality: "Snfc Cntrl", region: null, nearby: false },
  ]);
  const url = new URL(calls[0].url);
  expect(url.pathname).toBe("/v1/Account/MA_TEST/PhoneNumber/");
  expect(Object.fromEntries(url.searchParams)).toEqual({ country_iso: "US", type: "local", pattern: "415", services: "voice", limit: "5" });
  expect(calls[0].auth).toBe(`Basic ${btoa("MA_TEST:secret")}`);
});

test("a number is rented straight onto the inbound trunk, and its digits are its id", async () => {
  replies.push([201, { message: "created", status: "fulfilled", numbers: [{ number: "14155550186", status: "Success" }] }]);
  expect(await buyNumber("+14155550186")).toBe("14155550186");
  expect(calls[0]).toMatchObject({ method: "POST", url: "https://api.plivo.com/v1/Account/MA_TEST/PhoneNumber/14155550186/", body: { app_id: "trunk_in" } });
});

test("an order Plivo does not fulfil at once is given back, not left waiting", async () => {
  replies.push([201, { message: "created", status: "pending" }], [204, undefined]);
  await expect(buyNumber("+14155550186")).rejects.toThrow("pending");
  expect(calls[1]).toMatchObject({ method: "DELETE", url: "https://api.plivo.com/v1/Account/MA_TEST/Number/14155550186/" });
});

test("giving back a number Plivo no longer has counts as done; other failures throw", async () => {
  replies.push([404, { error: "not found" }]);
  await releaseNumber("14155550186");
  replies.push([500, { error: "unavailable" }]);
  await expect(releaseNumber("14155550186")).rejects.toThrow("500 unavailable");
});

test("new numbers come from PHONE_CARRIER, Telnyx unless set, and only a carrier with its settings counts as set up", () => {
  delete process.env.PHONE_CARRIER;
  expect(currentCarrier()).toBe("telnyx");
  process.env.PHONE_CARRIER = "plivo";
  expect(currentCarrier()).toBe("plivo");
  expect(carrierConfigured()).toBe(true);
  delete process.env.PLIVO_INBOUND_TRUNK_ID;
  expect(carrierConfigured()).toBe(false);
  process.env.PHONE_CARRIER = "twilio";
  expect(() => currentCarrier()).toThrow("telnyx or plivo");
  expect(carrierConfigured()).toBe(false);
});
