// Runs the phone on OpenAI alone: on a
// developer's machine behind a tunnel, `bun run openai-sip`, where it does
// nothing unless OPENAI_SIP_TEST_NUMBER is set, or as a service of its own
// (Dockerfile.openai-sip, ./hosting.ts), which the host's PORT tells it.
import WebSocket from "ws";
import { checkPin, claimOutbound, finishCall, markReported, resolveLine, startCall, verifyOwner } from "../convex";
import { MateLine, deliverCallReport } from "../mate-link";
import type { CallWorld, Sideband } from "./call";
import { hosting } from "./hosting";
import { logLine } from "./log";
import { sipTestConfig, sipTestServer } from "./server";

const SESSIONS = "api.openai.com/v1/live/sessions";
const CONTROL_TIMEOUT_MS = 20_000;
/** OpenAI answers a dial once the session is up, before anybody picks up. Giving up early would leave a call nobody can end. */
const DIAL_TIMEOUT_MS = 30_000;

/** A setting that is missing or wrong is said in one line, by name and never by value. */
function settings() {
  try {
    const host = hosting(process.env);
    return { host, config: sipTestConfig(process.env, host) };
  } catch (error) {
    console.error(`The OpenAI phone server did not start: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const { host, config } = settings();
if (!config) {
  console.log("The OpenAI SIP test route is off: OPENAI_SIP_TEST_NUMBER is not set.");
  process.exit(0);
}

const { trunks } = config;
const headers = { Authorization: `Bearer ${config.apiKey}` };
const log: CallWorld["log"] = (message, fields) => console.log(logLine(message, fields));

const world: CallWorld = {
  resolveLine,
  checkPin,
  verifyOwner,
  startCall,
  claimCall: claimOutbound,
  finishCall,
  deliverReport: (mateId, report) => deliverCallReport(mateId, report, (error) => log("call report not taken yet", { error: String(error) })),
  markReported,
  mateLine: (mateId) => new MateLine(mateId),
  control: async (sessionId, action, body) => {
    try {
      const response = await fetch(`https://${SESSIONS}/${encodeURIComponent(sessionId)}/${action}`, {
        method: "POST",
        headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
      });
      const told = response.ok ? null : ((await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null);
      return { status: response.status, code: told?.error?.code ?? told?.error?.message ?? "" };
    } catch (error) {
      return { status: 0, code: String(error) };
    }
  },
  dial: async (carrier, session, from, to) => {
    const trunk = trunks[carrier];
    if (!trunk) return { status: 400, code: "no trunk login", sessionId: null };
    try {
      const response = await fetch(`https://${SESSIONS}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ session, transport: { type: "sip", destination: to, trunk: { provider_url: trunk.url, auth: { type: "digest", username: trunk.username, password: trunk.password }, caller_number: from } } }),
        signal: AbortSignal.timeout(DIAL_TIMEOUT_MS),
      });
      const told = (await response.json().catch(() => null)) as { session?: { id?: string }; error?: { code?: string; message?: string } } | null;
      return { status: response.status, code: told?.error?.code ?? told?.error?.message ?? "", sessionId: (response.ok && told?.session?.id) || null };
    } catch (error) {
      return { status: 0, code: String(error), sessionId: null };
    }
  },
  attach: (sessionId) => new WebSocket(`wss://${SESSIONS}/${encodeURIComponent(sessionId)}/attach`, { headers }) as unknown as Sideband,
  log,
};

const { server, stop } = sipTestServer(config, world);
const port = host?.port ?? Number(process.env.OPENAI_SIP_PORT ?? 8790);
// On a developer's machine, for this machine only: the tunnel is what the
// internet reaches. On a host, on every address, IPv6 for Flue's included.
server.listen({ port, ...(host ? {} : { host: "127.0.0.1" }) }, () => log("the OpenAI phone server is listening", { port, atOnce: config.calls ?? 1, numbers: config.numbers.map((number) => number.slice(-4)), callsOut: Object.keys(trunks).filter((carrier) => trunks[carrier as keyof typeof trunks]), doors: (["telnyx", "plivo"] as const).filter((carrier) => config.doors?.[carrier]) }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
  log("stopping: no new calls, and those in progress may finish", { waitSeconds: (host?.graceMs ?? 0) / 1000 });
  void stop(host?.graceMs).then(() => process.exit(0));
});
