// Calls out through OpenAI from a Plivo number: the trunk is picked by the
// number's carrier, dialled once, and made by a script that touches no other
// trunk.
import { expect, test } from "bun:test";
import { TRUNK_NAME, setupTrunk } from "../apps/agents/phone/scripts/setup-plivo-openai.ts";
import { plivoLoginFaults, prepareCall, trunkFaults } from "../apps/agents/phone/src/openai-sip/outbound.ts";
import { sipTestConfig } from "../apps/agents/phone/src/openai-sip/server.ts";

const NUMBER = "+14145550133";
const CALL = { direction: "outbound", key: "3f0c7a52-9d1e-4c55-8a0b-0123456789ab", from: NUMBER, to: "+12125550199", reason: "Dinner.", briefing: "A table for two." };
const LINE = { numberId: "matePhoneNumbers:ivy", mateId: "mates:ivy", phoneNumber: NUMBER, carrier: "plivo", route: "openai", mateName: "Ivy", instructions: "", timezone: "America/New_York", ownerName: "Ada", role: "guest", ownerVerified: true, hasPin: true, verifying: false, refusal: null };
const TRUNK = { url: "sips:123.zt.plivo.com:5061", username: "casuro1", password: "secret_1" };
const ENV = { OPENAI_SIP_TEST_NUMBER: NUMBER, OPENAI_API_KEY: "sk", OPENAI_WEBHOOK_SECRET: "whsec_x" };
const PLIVO = { PLIVO_OPENAI_SIP_URL: TRUNK.url, PLIVO_OPENAI_SIP_USERNAME: TRUNK.username, PLIVO_OPENAI_SIP_PASSWORD: TRUNK.password };
const TELNYX = { TELNYX_OPENAI_SIP_USERNAME: "u", TELNYX_OPENAI_SIP_PASSWORD: "p" };

function world(dial) {
  const w = { dials: [], claims: 0, finished: [] };
  return Object.assign(w, {
    resolveLine: async () => LINE,
    claimCall: async () => (w.claims++, { claimed: true }),
    dial: async (carrier, _session, from, to) => (w.dials.push({ carrier, from, to }), dial),
    finishCall: async (input) => (w.finished.push(input), { mateId: LINE.mateId, report: {} }),
    deliverReport: async () => true,
    markReported: async () => undefined,
    log: () => undefined,
  });
}
const callsOut = (env) => (carrier) => Boolean(sipTestConfig({ ...ENV, ...env }).trunks[carrier]);

test("a Plivo number dials once through Plivo's trunk, with itself as caller ID, whatever comes back", async () => {
  for (const [status, outcome] of [[403, "failed"], [502, "unclear"], [0, "unclear"]]) {
    const w = world({ status, code: "", sessionId: null });
    const { answer, run } = await prepareCall(w, CALL, callsOut({ ...PLIVO, ...TELNYX }));
    expect(answer).toEqual({ placed: true });
    await run(new AbortController().signal);
    expect(w.dials).toEqual([{ carrier: "plivo", from: NUMBER, to: CALL.to }]);
    expect(w.finished[0].outcome).toBe(outcome);
  }
});

test("Telnyx's login is never used for a Plivo number", async () => {
  const w = world({ status: 201, code: "", sessionId: "live" });
  expect((await prepareCall(w, CALL, callsOut(TELNYX))).answer.placed).toBe(false);
  expect([w.claims, w.dials]).toEqual([0, []]);
});

test("the check names what is wrong and never shows a login", () => {
  expect(trunkFaults("plivo", sipTestConfig({ ...ENV, ...PLIVO }).trunks.plivo)).toEqual([]);
  expect(trunkFaults("plivo", undefined)[0]).toContain("PLIVO_OPENAI_SIP_URL");
  expect(trunkFaults("telnyx", undefined)[0]).toContain("TELNYX_OPENAI_SIP_USERNAME");
  expect(trunkFaults("telnyx", { url: "sips:sip.telnyx.com:5061", username: "u", password: "p" })).toEqual([]);
  for (const url of ["sip:123.zt.plivo.com:5061", "sips:123.zt.plivo.com:5060", "123.zt.plivo.com", "sips:123.zt.plivo.com.evil.test"]) expect(trunkFaults("plivo", { ...TRUNK, url }).length).toBe(1);
  for (const username of ["", "four", "with-dash", "a".repeat(21)]) expect(plivoLoginFaults(username, TRUNK.password).length).toBe(1);
  for (const password of ["", "a_1", "onlyletters1", "has-dash_1", `${"a".repeat(20)}_`]) expect(plivoLoginFaults(TRUNK.username, password).length).toBe(1);
  expect(plivoLoginFaults("bad-name", "badpass-1").join()).not.toMatch(/bad-name|badpass/);
});

/** Plivo's Zentrunk API, as far as the script asks it. */
function plivo({ trunks = [], credentials = [], secure = true, refuse = false } = {}) {
  const sent = [];
  const api = async (method, path, body) => {
    if (method !== "GET") sent.push({ method, path, body });
    if (method === "DELETE") return {};
    if (path === "/Credential/") return { credential_uuid: "cred" };
    if (path === "/Trunk/") {
      if (refuse) throw new Error("Plivo POST /Trunk/: 403");
      return { trunk_id: "987" };
    }
    const [list, query] = path.split("?");
    if (query) {
      const offset = Number(new URLSearchParams(query).get("offset"));
      return { objects: (list === "/Trunk/" ? trunks : credentials).slice(offset, offset + 20) };
    }
    return { object: { trunk_id: "987", name: TRUNK_NAME, trunk_domain: "987.zt.plivo.com", secure } };
  };
  return { api, sent };
}

test("the trunk is made once, encrypted, and no other is touched", async () => {
  const others = Array.from({ length: 20 }, (_, i) => ({ name: `other-${i}`, trunk_id: String(i) }));
  const fresh = plivo({ trunks: others });
  expect(await setupTrunk(fresh.api, TRUNK.username, TRUNK.password)).toEqual({ url: "sips:987.zt.plivo.com:5061", made: true });
  expect(fresh.sent).toEqual([
    { method: "POST", path: "/Credential/", body: { name: TRUNK_NAME, username: TRUNK.username, password: TRUNK.password } },
    { method: "POST", path: "/Trunk/", body: { name: TRUNK_NAME, trunk_direction: "outbound", secure: true, credential_uuid: "cred" } },
  ]);
  // Found on the second page, and left as it is.
  const again = plivo({ trunks: [...others, { name: TRUNK_NAME, trunk_id: "987" }] });
  expect(await setupTrunk(again.api, TRUNK.username, TRUNK.password)).toEqual({ url: "sips:987.zt.plivo.com:5061", made: false });
  expect(again.sent).toEqual([]);
});

test("a login Plivo would refuse is not sent, and a refused trunk leaves no login behind", async () => {
  const bad = plivo();
  await expect(setupTrunk(bad.api, "with-dash", TRUNK.password)).rejects.toThrow("USERNAME");
  expect(bad.sent).toEqual([]);
  const refused = plivo({ refuse: true });
  await expect(setupTrunk(refused.api, TRUNK.username, TRUNK.password)).rejects.toThrow("403");
  expect(refused.sent.at(-1)).toMatchObject({ method: "DELETE", path: "/Credential/cred/" });
  // Made after all, though the answer never came: its login stays.
  const late = plivo();
  const trunks = [];
  const api = async (method, path, body) => {
    if (method === "POST" && path === "/Trunk/") {
      trunks.push({ name: TRUNK_NAME, trunk_id: "987" });
      throw new Error("timed out");
    }
    return path.startsWith("/Trunk/?") ? { objects: trunks } : late.api(method, path, body);
  };
  await expect(setupTrunk(api, TRUNK.username, TRUNK.password)).rejects.toThrow("timed out");
  expect(late.sent.map(({ method }) => method)).toEqual(["POST"]);
  await expect(setupTrunk(plivo({ secure: false }).api, TRUNK.username, TRUNK.password)).rejects.toThrow("secure");
  await expect(setupTrunk(plivo({ credentials: [{ name: TRUNK_NAME, credential_uuid: "old" }] }).api, TRUNK.username, TRUNK.password)).rejects.toThrow("Delete that login");
});
