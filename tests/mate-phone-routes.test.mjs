// What carries a mate's number, LiveKit or OpenAI:
// bought, given back and moved on both carriers,
// and what becomes of a purchase that breaks half way. The phone actions run
// for real against the in-memory database and stand-ins for Telnyx's and
// Plivo's APIs.
import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { Db } from "./phone-db.mjs";

const SETTINGS = {
  FLUE_AGENT_SECRET: "server",
  RESEND_API_KEY: "re_fake",
  CONVEX_CLOUD_URL: "https://happy-animal-123.convex.cloud",
  TELNYX_API_KEY: "tx-secret",
  TELNYX_SIP_CONNECTION_ID: "tx_livekit",
  TELNYX_OPENAI_APP_ID: "tx_openai",
  PLIVO_AUTH_ID: "MA_TEST",
  PLIVO_AUTH_TOKEN: "pl-secret",
  PLIVO_INBOUND_TRUNK_ID: "pl_livekit",
  PLIVO_OPENAI_APP_ID: "pl_openai",
};
const HOMES = { telnyx: { livekit: "tx_livekit", openai: "tx_openai" }, plivo: { livekit: "pl_livekit", openai: "pl_openai" } };
const NUMBER = "+14155550123";
const NEXT = "+14155550124";

// --- The carriers: the numbers each holds, by E.164 ---

/** `break(method, path)` may answer a request itself: a status and a body, or a throw. */
let carriers;
const json = (status, body) => new Response(body === undefined ? "" : JSON.stringify(body), { status });

function telnyxAnswers(method, path, query, body) {
  const held = carriers.telnyx;
  const byId = (id) => Object.values(held).find((n) => n.id === id);
  const data = (d) => json(200, { data: d });
  if (path === "/available_phone_numbers") return data([{ phone_number: NUMBER }, { phone_number: NEXT }]);
  if (path === "/number_orders") {
    const [{ phone_number }] = body.phone_numbers;
    held[phone_number] = { id: `tx_${phone_number}`, phone_number, status: "active", connection_id: carriers.landsOn ?? body.connection_id, translated_number: "", customer_reference: body.customer_reference };
    return data({ id: "order_1", status: "success" });
  }
  if (path === "/phone_numbers") return data([held[query.get("filter[phone_number]")]].filter(Boolean));
  if (path.startsWith("/connections/") || path.startsWith("/call_control_applications/")) {
    const home = carriers.homes[path.split("/")[2]];
    return home && home.app === path.startsWith("/call") ? data(home) : json(404, { errors: [{ title: "Resource not found" }] });
  }
  const [, , id, voice] = path.split("/");
  const number = byId(id);
  if (!number) return json(404, { errors: [{ title: "Resource not found" }] });
  if (method === "DELETE") return delete held[number.phone_number], data({});
  if (method === "PATCH") {
    // As documented: /voice takes no connection, and the number itself no translation.
    if (voice ? "connection_id" in body : "translated_number" in body) return json(422, { errors: [{ title: "Unexpected field" }] });
    if (!carriers.stuck) Object.assign(number, body);
  }
  return data(number);
}

function plivoAnswers(method, path, body) {
  const held = carriers.plivo;
  const [, , , , kind, a, b] = path.split("/");
  if (kind === "PhoneNumber" && !a) return json(200, { objects: [NUMBER, NEXT].map((n) => ({ number: n.slice(1) })) });
  if (kind === "PhoneNumber") {
    held[`+${a}`] = { app: carriers.landsOn ?? body.app_id };
    return json(201, { status: "fulfilled" });
  }
  if (kind === "Zentrunk" || kind === "Application") {
    const home = carriers.homes[kind === "Zentrunk" ? b : a];
    return home && home.app === (kind === "Application") ? json(200, kind === "Zentrunk" ? { object: home } : home) : json(404, { error: "not found" });
  }
  const number = held[`+${a}`];
  if (!number) return json(404, { error: "not found" });
  if (method === "DELETE") return delete held[`+${a}`], json(204);
  if (method === "POST" && !carriers.stuck) number.app = body.app_id;
  return json(200, { number: a, active: true, application: `/v1/Account/MA_TEST/Application/${number.app}/` });
}

const sent = [];
const requests = [];
const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, env: { ...process.env } };

beforeEach(() => {
  delete process.env.PHONE_CARRIER;
  delete process.env.PHONE_CALL_ROUTE;
  Object.assign(process.env, SETTINGS);
  sent.length = 0;
  requests.length = 0;
  carriers = {
    telnyx: {},
    plivo: {},
    homes: {
      tx_livekit: { app: false, active: true },
      tx_openai: { app: true, active: true, webhook_event_url: "https://phone.test/telnyx/calls" },
      pl_livekit: { app: false, trunk_status: "enabled" },
      pl_openai: { app: true, enabled: true, answer_url: "https://phone.test/plivo/answer" },
    },
  };
  // Waits between looks at a carrier are not waited for.
  globalThis.setTimeout = (fn) => real.setTimeout(fn, 0);
  globalThis.fetch = async (address, init = {}) => {
    const url = new URL(String(address));
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url.hostname === "api.resend.com") return sent.push(body), json(200, { id: "mail" });
    const path = url.pathname.replace(/^\/v2/, "");
    requests.push(`${method} ${path}`);
    const broken = carriers.break?.(method, path);
    if (broken) return broken;
    if (url.hostname === "api.telnyx.com") return telnyxAnswers(method, path, url.searchParams, body);
    if (url.hostname === "api.plivo.com") return plivoAnswers(method, url.pathname, body);
    throw new Error(`unexpected request to ${url.hostname}`);
  };
});

afterEach(() => {
  globalThis.fetch = real.fetch;
  globalThis.setTimeout = real.setTimeout;
  for (const key of [...Object.keys(SETTINGS), "PHONE_CARRIER", "PHONE_CALL_ROUTE"]) {
    if (real.env[key] === undefined) delete process.env[key];
    else process.env[key] = real.env[key];
  }
});

// --- The world ---

const actions = await import("../apps/web/convex/mates/phoneActions.ts");
const phone = await import("../apps/web/convex/mates/phone.ts");
const modules = {
  "mates/phone": phone,
  "mates/phoneRequests": await import("../apps/web/convex/mates/phoneRequests.ts"),
  "mates/phoneActions": actions,
};

function world(line) {
  const scheduled = [];
  const db = new Db({
    users: [{ _id: "users:ada", clerkId: "clerk-ada", firstName: "Ada", email: "ada@acme.test" }],
    organizations: [{ _id: "organizations:acme", name: "Acme", plan: "enterprise" }],
    memberships: [{ _id: "memberships:ada", orgId: "organizations:acme", userId: "users:ada", status: "active", role: "admin" }],
    mates: [{ _id: "mates:ivy", organizationId: "organizations:acme", ownerId: "users:ada", name: "Ivy", instructions: "" }],
    matePhoneNumbers: line ? [{ _id: "line", organizationId: "organizations:acme", ownerId: "users:ada", mateId: "mates:ivy", status: "active", phoneNumber: NUMBER, enabledAt: 1, ...line }] : [],
    matePhoneRequests: [],
    creditWallets: [],
  });
  const book = (at, fn, args) => void scheduled.push({ at, fn: getFunctionName(fn).split(":")[1], args });
  const ctx = {
    db,
    auth: { getUserIdentity: async () => ({ subject: "clerk-ada" }) },
    scheduler: { runAfter: async (at, fn, args) => book(at, fn, args), runAt: async (at, fn, args) => book(at, fn, args) },
  };
  const run = async (ref, args) => {
    const [path, name] = getFunctionName(ref).split(":");
    return await modules[path][name]._handler(ctx, args);
  };
  ctx.runQuery = ctx.runMutation = ctx.runAction = run;
  return {
    ctx,
    scheduled,
    lines: db.rows.matePhoneNumbers,
    db,
    buy: () => actions.request._handler(ctx, { mateId: "mates:ivy", phoneNumber: NUMBER, areaCode: "415", agreed: true }),
    settle: (attempt) => actions.settlePurchase._handler(ctx, { numberId: db.rows.matePhoneNumbers[0]._id, attempt }),
    move: (to, apply, deployment = "happy-animal-123") => actions.moveNumber._handler(ctx, { deployment, phoneNumber: NUMBER, to, apply }),
  };
}

const idAt = (carrier) => (carrier === "telnyx" ? `tx_${NUMBER}` : NUMBER.slice(1));
const homeAt = (carrier, number = NUMBER) => (carrier === "telnyx" ? carriers.telnyx[number]?.connection_id : carriers.plivo[number]?.app);
/** A number already held, on some home of its carrier. */
const hold = (carrier, home, extra = {}) =>
  (carriers[carrier][NUMBER] = carrier === "telnyx" ? { id: idAt(carrier), phone_number: NUMBER, status: "active", connection_id: home, translated_number: "", customer_reference: "mate:mates:ivy", ...extra } : { app: home });

const isOrder = (method, path) => method === "POST" && (path === "/number_orders" || path.includes("/PhoneNumber/"));

for (const carrier of ["telnyx", "plivo"]) {
  describe(carrier, () => {
    beforeEach(() => void (process.env.PHONE_CARRIER = carrier));

    for (const route of ["livekit", "openai"]) {
      test(`a number bought on ${route} sits on its home there, says so for calls out, and is given back`, async () => {
        if (route === "openai") process.env.PHONE_CALL_ROUTE = "openai"; // LiveKit is what no setting means.
        const w = world();
        expect(await w.buy()).toEqual({ status: "active", phoneNumber: NUMBER, substituted: false });
        expect(homeAt(carrier)).toBe(HOMES[carrier][route]);
        expect(w.lines[0]).toMatchObject({ status: "active", carrier, carrierNumberId: idAt(carrier) });
        expect(w.lines[0].callRoute).toBe(route === "openai" ? "openai" : undefined);

        // A call out asks the row which way to leave, and through whose trunk.
        const secret = process.env.FLUE_AGENT_SECRET;
        expect(await phone.prepareOutboundForAgent._handler(w.ctx, { secret, mateId: "mates:ivy", to: "+14155550199" })).toMatchObject({ ok: true, from: NUMBER, route });
        expect(await phone.resolveForAgent._handler(w.ctx, { secret, dialled: NUMBER, caller: "" })).toMatchObject({ mateId: "mates:ivy", route, carrier });

        // The setting moving on does not strand it.
        process.env.PHONE_CALL_ROUTE = route === "openai" ? "livekit" : "openai";
        await actions.releaseNow._handler(w.ctx, { numberId: w.lines[0]._id });
        expect(carriers[carrier]).toEqual({});
        expect(w.lines[0].status).toBe("released");
      });
    }

    test("a number that lands on the wrong home is put on OpenAI's before it is the mate's", async () => {
      process.env.PHONE_CALL_ROUTE = "openai";
      carriers.landsOn = HOMES[carrier].livekit;
      await world().buy();
      expect(homeAt(carrier)).toBe(HOMES[carrier].openai);
    });

    test("nothing is sold or charged while OpenAI's home is missing or switched off", async () => {
      process.env.PHONE_CALL_ROUTE = "openai";
      for (const home of [undefined, { app: true, active: false, enabled: false, answer_url: "https://x.test", webhook_event_url: "https://x.test" }, { app: true, active: true, enabled: true }]) {
        carriers.homes[HOMES[carrier].openai] = home;
        const w = world();
        await expect(w.buy()).rejects.toThrow("cannot be bought right now");
        expect(w.lines).toEqual([]);
        expect(carriers[carrier]).toEqual({});
      }
    });

    test("a refused order buys the next number in the area code, on the same route", async () => {
      process.env.PHONE_CALL_ROUTE = "openai";
      let refused = false;
      carriers.break = (method, path) => (isOrder(method, path) && !refused ? ((refused = true), json(400, { error: "gone" })) : undefined);
      const w = world();
      expect(await w.buy()).toEqual({ status: "active", phoneNumber: NEXT, substituted: true });
      expect(w.lines[0]).toMatchObject({ phoneNumber: NEXT, callRoute: "openai" });
      expect(homeAt(carrier, NEXT)).toBe(HOMES[carrier].openai);
    });

    test("an order whose answer was lost buys no other number, and is the mate's a minute later", async () => {
      process.env.PHONE_CALL_ROUTE = "openai";
      const w = world();
      // The carrier sells it; we never hear so.
      carriers.break = (method, path) => {
        if (!isOrder(method, path)) return;
        hold(carrier, HOMES[carrier].openai);
        throw new Error("network down");
      };
      await expect(w.buy()).rejects.toThrow("taking longer than usual");
      expect(requests.filter((r) => isOrder(...r.split(" ")))).toHaveLength(1);
      expect(w.lines[0]).toMatchObject({ status: "provisioning", carrier, callRoute: "openai" });
      expect(w.scheduled).toContainEqual({ at: 60_000, fn: "settlePurchase", args: { numberId: w.lines[0]._id, attempt: 0 } });

      carriers.break = undefined;
      await w.settle(0);
      expect(w.lines[0]).toMatchObject({ status: "active", callRoute: "openai", carrierNumberId: idAt(carrier) });
      expect(w.lines[0].settleAttempts).toBeUndefined();
      expect(w.scheduled.at(-1).fn).toBe("notifyPurchase");
      // The look booked at the start, and the one booked by the first, find it done.
      await w.settle(0);
      await w.settle(1);
      expect(w.lines[0].status).toBe("active");
    });

    test("an order that never came to anything is refunded, on the second look", async () => {
      const w = world();
      carriers.break = (method, path) => (isOrder(method, path) ? json(502, { error: "bad gateway" }) : undefined);
      await expect(w.buy()).rejects.toThrow("taking longer than usual");
      await w.settle(0);
      expect(w.lines).toHaveLength(1);
      await w.settle(1);
      expect(w.lines).toEqual([]);
      expect(sent.at(-1).subject).toBe("Ivy's phone number could not be set up");
    });

    test("a number the carrier will not move is kept trying, then given back and refunded", async () => {
      process.env.PHONE_CALL_ROUTE = "openai";
      carriers.landsOn = HOMES[carrier].livekit;
      carriers.stuck = true;
      const w = world();
      await expect(w.buy()).rejects.toThrow("taking longer than usual");
      for (const attempt of [0, 1, 2]) {
        await w.settle(attempt);
        expect(w.lines[0].status).toBe("provisioning");
        expect(w.scheduled.at(-1)).toEqual({ at: phone.SETTLE_RETRY_MS[attempt], fn: "settlePurchase", args: { numberId: w.lines[0]._id, attempt: attempt + 1 } });
      }
      // Even giving it back can fail; the next look is already booked.
      carriers.break = (method) => (method === "DELETE" ? json(500, { error: "unavailable" }) : undefined);
      const id = w.lines[0]._id;
      await expect(w.settle(3)).rejects.toThrow("500");
      expect(w.scheduled.at(-1)).toMatchObject({ fn: "settlePurchase", args: { numberId: id, attempt: 4 } });
      carriers.break = undefined;
      await w.settle(4);
      expect(carriers[carrier]).toEqual({});
      expect(w.lines).toEqual([]);
    });

    test("a purchase whose action died is found by the look booked when it began", async () => {
      const w = world({ status: "provisioning", carrier, callRoute: "openai" });
      hold(carrier, HOMES[carrier].openai);
      await w.settle(0);
      expect(w.lines[0].status).toBe("active");
    });

    test("a number for a mate that is gone meanwhile is given back", async () => {
      const w = world({ status: "provisioning", carrier });
      hold(carrier, HOMES[carrier].livekit);
      w.db.rows.mates.length = 0;
      await w.settle(0);
      expect(carriers[carrier]).toEqual({});
      expect(w.lines).toEqual([]);
      expect(sent).toEqual([]);
    });

    test("moving looks first, changes only when told to, and goes back the same way", async () => {
      const w = world({ carrier, carrierNumberId: idAt(carrier) });
      const { livekit, openai } = HOMES[carrier];
      hold(carrier, livekit);
      const look = await w.move("openai", false);
      expect(look).toMatchObject({ carrier, before: { on: "livekit", home: livekit }, changes: { carrier: true, row: true }, fault: null, applied: false });
      expect(look.notes).toEqual(["the owner's phone is not verified", "no PIN is set"]);
      expect(requests.every((r) => r.startsWith("GET "))).toBe(true);
      expect(w.lines[0].callRoute).toBeUndefined();

      expect(await w.move("openai", true)).toMatchObject({ applied: true, after: { on: "openai", home: openai } });
      expect([homeAt(carrier), w.lines[0].callRoute]).toEqual([openai, "openai"]);
      expect(await w.move("openai", true)).toMatchObject({ applied: false, changes: { carrier: false, row: false } });

      expect(await w.move("livekit", true)).toMatchObject({ applied: true, rowBefore: "openai", after: { on: "livekit" } });
      expect(homeAt(carrier)).toBe(livekit);
      expect(w.lines[0].callRoute).toBeUndefined();
    });

    test("a move the carrier does not show leaves our row alone, and the next run finishes it", async () => {
      const w = world({ carrier, carrierNumberId: idAt(carrier) });
      hold(carrier, HOMES[carrier].livekit);
      carriers.stuck = true;
      await expect(w.move("openai", true)).rejects.toThrow(`says it is on ${HOMES[carrier].livekit}`);
      expect(w.lines[0].callRoute).toBeUndefined();
      carriers.stuck = false;
      expect(await w.move("openai", true)).toMatchObject({ applied: true });
      expect(w.lines[0].callRoute).toBe("openai");
    });

    test("no number is moved to a home that would answer nobody", async () => {
      const w = world({ carrier, carrierNumberId: idAt(carrier), callRoute: "openai" });
      hold(carrier, HOMES[carrier].openai);
      carriers.homes[HOMES[carrier].livekit] = { app: false, active: false, trunk_status: "disabled" };
      const move = await w.move("livekit", true);
      expect(move.applied).toBe(false);
      expect(move.fault).toMatch(/LiveKit/);
      expect(homeAt(carrier)).toBe(HOMES[carrier].openai);
      expect(w.lines[0].callRoute).toBe("openai");
    });
  });
}

test("a Telnyx number moved off the test trunk has its Translated Number emptied, or nobody could tell whose line rang", async () => {
  const w = world({ telnyxNumberId: idAt("telnyx"), callRoute: "openai" }); // As rows were before carriers.
  hold("telnyx", "tx_test_trunk", { translated_number: "proj_x" });
  expect((await w.move("openai", false)).before).toEqual({ on: "other", home: "tx_test_trunk", rewritten: true });
  expect(await w.move("openai", true)).toMatchObject({ applied: true, changes: { carrier: true, row: false }, after: { on: "openai", rewritten: false } });
  expect(carriers.telnyx[NUMBER].translated_number).toBe("");
});

test("a Telnyx number another deployment bought is neither taken nor given back", async () => {
  const w = world({ status: "provisioning", carrier: "telnyx" });
  hold("telnyx", "tx_livekit", { customer_reference: "mate:somebody-elses" });
  await w.settle(0);
  await w.settle(1);
  expect(w.lines).toEqual([]);
  expect(carriers.telnyx[NUMBER]).toBeDefined();
});

test("a Telnyx number held with no reference is neither refunded nor given back, and is the mate's once the reference shows", async () => {
  const w = world({ status: "provisioning", carrier: "telnyx" });
  hold("telnyx", "tx_livekit", { customer_reference: null });
  for (let look = 0; look < 5; look++) await w.settle(look);
  expect(w.lines).toMatchObject([{ status: "provisioning", settleAttempts: 5 }]);
  expect(carriers.telnyx[NUMBER]).toBeDefined();
  carriers.telnyx[NUMBER].customer_reference = "mate:mates:ivy";
  await w.settle(5);
  expect(w.lines).toMatchObject([{ status: "active", carrierNumberId: idAt("telnyx") }]);
});

test("a deployment that was not named moves nothing and lists nothing", async () => {
  const w = world({ carrier: "telnyx", carrierNumberId: idAt("telnyx") });
  hold("telnyx", "tx_livekit");
  await expect(w.move("openai", true, "other-animal-9")).rejects.toThrow("not other-animal-9");
  await expect(phone.numbersToMove._handler(w.ctx, { deployment: "other-animal-9" })).rejects.toThrow("happy-animal-123");
  expect(requests).toEqual([]);
  expect(await phone.numbersToMove._handler(w.ctx, { deployment: "happy-animal-123" })).toEqual([NUMBER]);
});

test("the route for new numbers takes two words and no other", async () => {
  const { carrierConfigured, currentRoute } = await import("../apps/web/convex/lib/phoneCarrier.ts");
  expect(currentRoute()).toBe("livekit");
  process.env.PHONE_CALL_ROUTE = "OpenAI";
  expect(() => currentRoute()).toThrow("livekit or openai");
  expect(carrierConfigured()).toBe(false);
  process.env.PHONE_CALL_ROUTE = "openai";
  expect(carrierConfigured()).toBe(true);
  delete process.env.TELNYX_OPENAI_APP_ID;
  expect(carrierConfigured()).toBe(false);
});

// --- Before anything is switched on: no OpenAI setting at all ---

describe("with no OpenAI setting present", () => {
  const OPENAI = ["TELNYX_OPENAI_APP_ID", "PLIVO_OPENAI_APP_ID", "PHONE_CALL_ROUTE", "PHONE_OPENAI_SIP_URL"];
  beforeEach(() => OPENAI.forEach((name) => delete process.env[name]));

  for (const carrier of ["telnyx", "plivo"]) {
    test(`a ${carrier} number is bought for LiveKit, with those requests and no other`, async () => {
      process.env.PHONE_CARRIER = carrier;
      const w = world();
      // Nothing says a number takes over its order's reference: a purchase does not count on it.
      const answers = globalThis.fetch;
      const orders = [];
      globalThis.fetch = async (address, init) => {
        const response = await answers(address, init);
        if (isOrder(init?.method, new URL(String(address)).pathname.replace(/^\/v2/, ""))) orders.push(JSON.parse(init.body));
        for (const number of Object.values(carriers.telnyx)) number.customer_reference = null;
        return response;
      };
      expect(await w.buy()).toEqual({ status: "active", phoneNumber: NUMBER, substituted: false });
      expect(orders).toEqual([carrier === "telnyx" ? { phone_numbers: [{ phone_number: NUMBER }], connection_id: "tx_livekit", customer_reference: "mate:mates:ivy" } : { app_id: "pl_livekit" }]);
      expect(requests.filter((r) => !r.includes("vailable") && !/PhoneNumber\/$/.test(r))).toEqual(
        carrier === "telnyx" ? ["POST /number_orders", "GET /phone_numbers"] : [`POST /v1/Account/MA_TEST/PhoneNumber/${NUMBER.slice(1)}/`],
      );
      expect(w.lines[0]).not.toHaveProperty("callRoute");
      expect(w.lines[0]).toMatchObject({ status: "active", carrier, carrierNumberId: idAt(carrier) });
    });
  }

  test("a row from before there was a choice is LiveKit's: a call out makes a room, and asks nobody else", async () => {
    // The oldest rows have no carrier.
    const w = world({ telnyxNumberId: "tx_old" });
    const secret = process.env.FLUE_AGENT_SECRET;
    expect(await phone.resolveForAgent._handler(w.ctx, { secret, dialled: NUMBER, caller: "" })).toMatchObject({ route: "livekit", carrier: "telnyx" });

    const { phoneCall } = await import("../apps/agents/flue/src/channels/phone.ts");
    const keep = Object.fromEntries(["CONVEX_URL", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"].map((name) => [name, process.env[name]]));
    Object.assign(process.env, { CONVEX_URL: "https://convex.test", LIVEKIT_URL: "wss://livekit.test", LIVEKIT_API_KEY: "k", LIVEKIT_API_SECRET: "a livekit secret of some length" });
    const asked = [];
    globalThis.fetch = async (address, init) => {
      const url = new URL(address instanceof Request ? address.url : String(address));
      asked.push(url.hostname);
      if (url.hostname === "convex.test") {
        const { args } = JSON.parse(init.body);
        return json(200, { status: "success", value: await phone.prepareOutboundForAgent._handler(w.ctx, args[0]), logLines: [] });
      }
      asked.room = JSON.parse(init.body);
      return new Response(JSON.stringify({ sid: "RM_1", name: asked.room.name }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
      const { output } = await phoneCall("mates:ivy").run({ data: { to: "+14155550199", reason: "Dinner", briefing: "Book it", initiative: "owner" }, step: { do: async (_name, work) => await work() } });
      expect(output).toMatchObject({ placed: true, from: NUMBER, to: "+14155550199" });
      expect(asked).toEqual(expect.arrayContaining(["convex.test", "livekit.test"]));
      expect(asked.length).toBe(2);
      expect(JSON.stringify(asked.room)).toContain("mate-phone");
    } finally {
      for (const [name, value] of Object.entries(keep)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    }
  });

  test("a LiveKit call is priced as before, LiveKit's minutes included", () => {
    const rows = phone.callCostRows({ direction: "inbound", seconds: 60, carrier: "telnyx" }, { llm: { model: "openai/gpt-realtime-2.1", inputTokens: 1, outputTokens: 1, provider: "openai" } });
    expect(rows.map((row) => [row.component, row.provider])).toEqual([["telnyx", "telnyx"], ["livekit", "livekit"], ["llm", "openai"]]);
  });
});
