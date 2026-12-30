// Asks the OpenAI SIP test route for one call, as the mate's phone_call tool
// does (apps/agents/flue/src/channels/phone.ts), for a machine whose Flue
// does not have that code yet. It rings a real phone and costs money:
//   bun scripts/openai-sip-call.ts <the mate's number> <who to call, or "owner"> "<why>" "<what to say and find out>"
// With --check at the end it asks Convex everything a call is asked, whether
// the route is up, and whether this .env has the way out through the number's
// carrier and its address answers over TLS. It rings nobody. Whether the
// carrier takes the login only a call can tell.
import { anyApi } from "convex/server";
import { randomUUID } from "node:crypto";
import { connect } from "node:tls";
import { mateSeed, resolveLine } from "../src/convex";
import { convexClient, glueSecret } from "../src/glue";
import { trunkFaults } from "../src/openai-sip/outbound";
import { sipTestConfig } from "../src/openai-sip/server";
import type { DirectCall } from "../src/protocol";

const ROUTE = `http://127.0.0.1:${process.env.OPENAI_SIP_PORT ?? 8790}`;
/** Whether a trunk's address takes a TLS connection with a certificate for its name, as OpenAI will ask of it. */
const answersTls = (url: string) =>
  new Promise<boolean>((resolve) => {
    const [host, port = "5061"] = url.replace(/^sips:/, "").split(":");
    const done = (up: boolean) => (socket.destroy(), resolve(up));
    const socket = connect({ host, port: Number(port), servername: host, timeout: 10_000 }, () => done(socket.authorized));
    socket.on("error", () => done(false)).on("timeout", () => done(false));
  });

const words = process.argv.slice(2);
const check = words.includes("--check");
const [from, who, reason, briefing] = words.filter((word) => word !== "--check");
if (!from || !who || !reason || !briefing) throw new Error('usage: bun scripts/openai-sip-call.ts <from> <to> "<why>" "<briefing>"');
const mate = await resolveLine(from, from);
if (!mate) throw new Error("No mate has that number.");
const to = who === "owner" ? ((await mateSeed(mate.mateId)) as { phone?: { ownerNumber?: string | null } } | null)?.phone?.ownerNumber : who;
if (!to) throw new Error("The owner has not verified a phone on this line.");
const line = await resolveLine(from, to);
if (!line) throw new Error("No mate has that number.");

const prepared = (await convexClient().mutation(anyApi.mates.phone.prepareOutboundForAgent, { secret: glueSecret(), mateId: line.mateId, to, initiative: "owner" })) as
  | { ok: true; from: string; to: string; route?: string }
  | { ok: false; reason: string };
if (!prepared.ok) throw new Error(prepared.reason);
if (prepared.route !== "openai" && !check) throw new Error("That number's calls go through LiveKit.");

if (check) {
  const up = await fetch(`${ROUTE}/health`).then((response) => response.ok, () => false);
  const trunk = sipTestConfig(process.env)?.trunks[line.carrier];
  const faults = trunkFaults(line.carrier, trunk);
  if (trunk && !faults.length && !(await answersTls(trunk.url))) faults.push("the carrier's address does not answer over TLS");
  if (prepared.route !== "openai") faults.push("the number's callRoute is not openai, so its calls go through LiveKit");
  if (!up) faults.push("the route is not up");
  if (line.refusal) faults.push(line.refusal);
  console.log(JSON.stringify({ rings: false, ready: !faults.length, mate: line.mateName, from: from.slice(-4), to: prepared.to.slice(-4), role: line.role, hasPin: line.hasPin, carrier: line.carrier, route: prepared.route, routeUp: up, faults }));
  process.exit(faults.length ? 1 : 0);
}

const call: DirectCall = { direction: "outbound", key: randomUUID(), from: prepared.from, to: prepared.to, reason, briefing };
const response = await fetch(`${ROUTE}/calls`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${glueSecret()}` },
  body: JSON.stringify(call),
});
console.log(response.status, await response.text());
