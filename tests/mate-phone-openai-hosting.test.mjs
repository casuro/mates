// The phone on OpenAI alone as a service of its own: what it refuses to start
// without, how many calls it takes, and how it stops
// (apps/agents/phone/src/openai-sip/hosting.ts).
import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { hosting, missingSettings } from "../apps/agents/phone/src/openai-sip/hosting.ts";
import { sipTestConfig, sipTestServer } from "../apps/agents/phone/src/openai-sip/server.ts";

const NUMBER = "+14155550100";
const OWNER = "+16505550123";
const SECRET = `whsec_${Buffer.from("a test signing secret").toString("base64")}`;
const ENV = {
  PORT: "8080",
  OPENAI_API_KEY: "value-of-key",
  OPENAI_WEBHOOK_SECRET: SECRET,
  OPENAI_SIP_PROJECT_ID: "proj_abc",
  CONVEX_URL: "http://127.0.0.1:9",
  FLUE_AGENT_SECRET: "value-of-glue",
  FLUE_SELF_URL: "http://127.0.0.1:9",
  FLUE_ACCESS_TOKEN: "value-of-token",
  RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "1020",
  TELNYX_API_KEY: "value-of-telnyx",
  TELNYX_PUBLIC_KEY: "value-of-public",
};
const without = (...names) => Object.fromEntries(Object.entries(ENV).filter(([name]) => !names.includes(name)));

const until = async (what, ms = 5_000) => {
  const began = Date.now();
  while (!(await what())) {
    if (Date.now() - began > ms) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test("every missing setting is named, and none of the values is", () => {
  expect(missingSettings(ENV)).toEqual([]);
  expect(missingSettings(without("OPENAI_API_KEY", "FLUE_SELF_URL"))).toEqual(["OPENAI_API_KEY", "FLUE_SELF_URL"]);
  expect(missingSettings({ ...ENV, CONVEX_URL: "  " })).toEqual(["CONVEX_URL"]);
  let said = "";
  try {
    hosting(without("OPENAI_WEBHOOK_SECRET"));
  } catch (error) {
    said = error.message;
  }
  expect(said).toBe("these settings are missing: OPENAI_WEBHOOK_SECRET");
});

test("a carrier is set whole or not at all, and one of them must be able to send us calls", () => {
  expect(missingSettings(without("TELNYX_PUBLIC_KEY"))).toEqual(["TELNYX_PUBLIC_KEY"]);
  expect(missingSettings({ ...ENV, TELNYX_OPENAI_SIP_USERNAME: "u" })).toEqual(["TELNYX_OPENAI_SIP_PASSWORD"]);
  expect(missingSettings({ ...ENV, PLIVO_OPENAI_SIP_URL: "sips:1.zt.plivo.com:5061" })).toEqual(["PLIVO_OPENAI_SIP_USERNAME", "PLIVO_OPENAI_SIP_PASSWORD"]);
  const none = without("TELNYX_API_KEY", "TELNYX_PUBLIC_KEY");
  expect(missingSettings(none)).toEqual(["TELNYX_API_KEY with TELNYX_PUBLIC_KEY, or PLIVO_AUTH_TOKEN"]);
  expect(missingSettings({ ...none, PLIVO_AUTH_TOKEN: "t" })).toEqual([]);
});

test("the host's port, how many calls, and a wait that ends before the host's own", () => {
  expect(hosting(without("PORT"))).toBeNull();
  expect(hosting(ENV)).toEqual({ port: 8080, calls: 50, graceMs: 960_000 });
  expect(hosting({ ...ENV, OPENAI_SIP_MAX_CALLS: "3" }).calls).toBe(3);
  expect(() => hosting({ ...ENV, OPENAI_SIP_MAX_CALLS: "0" })).toThrow("OPENAI_SIP_MAX_CALLS");
  expect(() => hosting({ ...ENV, RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "30" })).toThrow("RAILWAY_DEPLOYMENT_DRAINING_SECONDS");
  // On a host no number has to be listed: a ticket names the one that was rung.
  expect(sipTestConfig(ENV)).toBeNull();
  expect(sipTestConfig(ENV, hosting(ENV))).toMatchObject({ numbers: [], calls: 50, doors: { projectId: "proj_abc" } });
});

/** OpenAI, Convex and the mate; each call's socket is kept by its session. */
function world() {
  const w = { controls: [], sockets: {}, finished: [], dials: 0 };
  return Object.assign(w, {
    resolveLine: async () => ({ numberId: "n", mateId: "m", organizationId: "o", ownerId: "u", phoneNumber: NUMBER, carrier: "telnyx", route: "openai", mateName: "Ivy", instructions: "", timezone: null, ownerName: "Ada", role: "owner", ownerVerified: true, hasPin: true, verifying: false, refusal: null }),
    checkPin: async () => ({ ok: true }),
    startCall: async () => undefined,
    claimCall: async () => ({ claimed: true }),
    dial: async () => ({ status: 201, code: "", sessionId: `live_out${++w.dials}` }),
    finishCall: async (input) => (w.finished.push(input), { mateId: "m", report: { idempotencyKey: "k" } }),
    deliverReport: async () => true,
    markReported: async () => undefined,
    mateLine: () => ({ ask: async () => ({ kind: "answered", text: "Done." }), progress: () => null, recent: async () => "" }),
    control: async (id, action, body) => {
      w.controls.push({ id, action, ...(body?.status_code ? { status: body.status_code } : {}) });
      if (action === "hangup") setTimeout(() => w.over(id), 5);
      return { status: 200, code: "" };
    },
    over: (id) => w.sockets[id].message(JSON.stringify({ type: "session.closed", usage: { seconds: 9 } })),
    attach: (id) => {
      w.sockets[id] = {};
      return { on: (name, listener) => void (w.sockets[id][name] = listener), send: () => undefined, close: () => undefined };
    },
    log: () => undefined,
  });
}

const cleanup = [];
afterEach(async () => {
  for (const clean of cleanup.splice(0)) await clean();
});

async function serve(calls) {
  const w = world();
  const { server, stop } = sipTestServer({ numbers: [NUMBER], apiKey: "sk", webhookSecret: SECRET, agentSecret: "glue", trunks: { telnyx: { url: "sips:t", username: "u", password: "p" } }, ...(calls ? { calls } : {}) }, w);
  cleanup.push(() => stop());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    w,
    stop,
    health: async () => (await fetch(`${url}/health`)).status,
    rings: async (id) => {
      const body = JSON.stringify({ id: `evt_${id}`, type: "live.transport.incoming", data: { type: "sip", session_id: id, sip_headers: [{ name: "From", value: `<sip:${OWNER}@sip.telnyx.com>` }, { name: "To", value: `<sip:${NUMBER}@sip.api.openai.com>` }] } });
      const at = Math.floor(Date.now() / 1000);
      const seal = createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`wh.${at}.${body}`).digest("base64");
      const { status } = await fetch(`${url}/openai/webhook`, { method: "POST", body, headers: { "webhook-id": "wh", "webhook-timestamp": String(at), "webhook-signature": `v1,${seal}` } });
      expect(status).toBe(200);
      await until(() => w.sockets[id]?.message || w.controls.some((c) => c.id === id && c.action === "reject"));
    },
    callsOut: async (key) => (await fetch(`${url}/calls`, { method: "POST", headers: { Authorization: "Bearer glue" }, body: JSON.stringify({ direction: "outbound", key, from: NUMBER, to: "+12125550199", reason: "Dinner.", briefing: "A table for two." }) })).json(),
  };
}
const turnedAway = (w) => w.controls.filter((c) => c.action === "reject");

test("calls in and out share the lines, and one that ends frees its own", async () => {
  const { w, rings, callsOut } = await serve(2);
  await rings("live_1");
  expect(await callsOut("a".repeat(20))).toEqual({ placed: true });
  await until(() => w.sockets.live_out1?.message);
  await rings("live_2");
  expect(turnedAway(w)).toEqual([{ id: "live_2", action: "reject", status: 486 }]);
  expect((await callsOut("b".repeat(20))).placed).toBe(false);
  w.over("live_1");
  await until(() => w.finished.length === 1);
  await rings("live_3");
  expect(w.controls.filter((c) => c.action === "accept").map((c) => c.id)).toEqual(["live_1", "live_3"]);
  expect(w.dials).toBe(1);
});

test("a stop takes no new call and lets those in progress finish", async () => {
  const { w, stop, rings, callsOut, health } = await serve(5);
  await rings("live_1");
  await rings("live_2");
  let stopped = false;
  const stopping = stop(60_000).then(() => (stopped = true));
  await rings("live_3");
  expect(turnedAway(w)).toEqual([{ id: "live_3", action: "reject", status: 486 }]);
  expect((await callsOut("c".repeat(20))).placed).toBe(false);
  // The host goes on checking while it waits.
  expect(await health()).toBe(200);
  w.over("live_1");
  await until(() => w.finished.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(stopped).toBe(false);
  w.over("live_2");
  await stopping;
  expect(w.finished.length).toBe(2);
  expect(w.controls.some((c) => c.action === "hangup")).toBe(false);
});

test("a call still on when the wait is over is hung up and recorded", async () => {
  const { w, stop, rings } = await serve(5);
  await rings("live_1");
  await stop(100);
  expect(w.controls.filter((c) => c.action === "hangup").map((c) => c.id)).toEqual(["live_1"]);
  expect(w.finished.length).toBe(1);
});

/** The server itself, with these settings and no others, away from any .env file. */
function start(env) {
  const child = Bun.spawn([process.execPath, fileURLToPath(new URL("../apps/agents/phone/src/openai-sip/main.ts", import.meta.url))], { cwd: tmpdir(), env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdout: "pipe", stderr: "pipe" });
  cleanup.push(async () => (child.kill("SIGKILL"), child.exited));
  return child;
}

test("launch is Telnyx alone: no Plivo setting is needed or asked for", () => {
  const env = { ...ENV, TELNYX_OPENAI_SIP_USERNAME: "u", TELNYX_OPENAI_SIP_PASSWORD: "p" };
  expect(Object.keys(env).filter((name) => name.startsWith("PLIVO"))).toEqual([]);
  const config = sipTestConfig(env, hosting(env));
  expect(config.trunks.telnyx).toBeDefined();
  expect([config.trunks.plivo, config.doors.plivo]).toEqual([undefined, undefined]);
});

test("with none of its settings the server does nothing", async () => {
  const child = start({});
  expect(await child.exited).toBe(0);
  expect(await new Response(child.stdout).text()).toContain("is off");
}, 20_000);

test("the server says what is missing and does not start", async () => {
  const child = start(without("OPENAI_API_KEY", "CONVEX_URL"));
  expect(await child.exited).toBe(1);
  const said = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  expect(said.trim()).toBe("The OpenAI phone server did not start: these settings are missing: OPENAI_API_KEY, CONVEX_URL");
}, 20_000);

test("the server answers on the host's port and leaves when told to", async () => {
  const free = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = free.port;
  await free.stop(true);
  const child = start({ ...ENV, PORT: String(port) });
  await until(() => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.status === 200, () => false), 15_000);
  child.kill("SIGTERM");
  expect(await child.exited).toBe(0);
  expect(await new Response(child.stdout).text()).not.toContain("value-of");
}, 20_000);
