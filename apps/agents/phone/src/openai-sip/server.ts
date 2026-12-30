// The webhook OpenAI calls when the carrier sends it a call, the door Flue
// asks for a call out at, and the switch the whole test route hangs on.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { ResolvedLine } from "../convex";
import type { DirectCallAnswer } from "../protocol";
import { TIMES, handleCall, type CallWorld } from "./call";
import { plivoAnswer, signedByPlivo, signedByTelnyx, telnyxApi, telnyxDoor, type Doors, type TelnyxApi } from "./door";
import { settled, type Hosting } from "./hosting";
import { directCall, prepareCall } from "./outbound";
import { incomingCall, signedByOpenAI } from "./webhook";

export interface SipTestConfig {
  /** The mate numbers this route answers, E.164: those on a carrier's connection to OpenAI. */
  numbers: string[];
  apiKey: string;
  webhookSecret: string;
  /** What Flue proves itself with when it asks for a call out (glue.ts). */
  agentSecret?: string;
  /** Each carrier's way out. A number whose carrier has none here is only answered. */
  trunks: Partial<Record<Carrier, Trunk>>;
  /** Where the carriers ask about a call in, for those that do. */
  doors?: Doors;
  /** Calls at one time, in and out together: one unless a host says more. */
  calls?: number;
}

type Carrier = ResolvedLine["carrier"];
export interface Trunk {
  /** Over TLS, as OpenAI requires. */
  url: string;
  username: string;
  password: string;
}

/** Telnyx has one address for every connection. Plivo gives each outbound trunk its own. */
const TELNYX_URL = "sips:sip.telnyx.com:5061";

/** A carrier's trunk from its settings, or nothing: half a login is none, and never a reason to stop answering calls. */
function trunkFrom(url: string | undefined, username: string | undefined, password: string | undefined): Trunk | undefined {
  return url?.trim() && username?.trim() && password?.trim() ? { url: url.trim(), username: username.trim(), password: password.trim() } : undefined;
}

/** The carriers' doors: each is shut until it can tell its carrier's requests from anybody else's. */
function doorsFrom(env: Record<string, string | undefined>, secret: string): Doors | undefined {
  const projectId = env.OPENAI_SIP_PROJECT_ID?.trim();
  if (!projectId) return undefined;
  if (!/^proj_\w+$/.test(projectId)) throw new Error("OPENAI_SIP_PROJECT_ID must be the project's ID, proj_ and what follows it");
  const [apiKey, publicKey, authToken] = [env.TELNYX_API_KEY, env.TELNYX_PUBLIC_KEY, env.PLIVO_AUTH_TOKEN].map((value) => value?.trim());
  return { projectId, secret, ...(apiKey && publicKey ? { telnyx: { apiKey, publicKey } } : {}), ...(authToken ? { plivo: { authToken } } : {}) };
}

/** The route's settings, or null while it is off, which on a developer's machine it is unless a number is named. On a host the tickets alone will do. */
export function sipTestConfig(env: Record<string, string | undefined>, host: Hosting | null = null): SipTestConfig | null {
  const numbers = [...new Set((env.OPENAI_SIP_TEST_NUMBER ?? "").split(",").map((number) => number.trim()).filter(Boolean))];
  if (!numbers.length && !host) return null;
  if (!numbers.every((number) => /^\+1\d{10}$/.test(number))) throw new Error("OPENAI_SIP_TEST_NUMBER must be US numbers, as +1 and ten digits, with commas between them");
  const apiKey = env.OPENAI_API_KEY;
  const webhookSecret = env.OPENAI_WEBHOOK_SECRET;
  if (!apiKey || !webhookSecret) throw new Error("OPENAI_API_KEY and OPENAI_WEBHOOK_SECRET must be set");
  const trunks: SipTestConfig["trunks"] = {
    telnyx: trunkFrom(TELNYX_URL, env.TELNYX_OPENAI_SIP_USERNAME, env.TELNYX_OPENAI_SIP_PASSWORD),
    plivo: trunkFrom(env.PLIVO_OPENAI_SIP_URL, env.PLIVO_OPENAI_SIP_USERNAME, env.PLIVO_OPENAI_SIP_PASSWORD),
  };
  return { numbers, apiKey, webhookSecret, agentSecret: env.FLUE_AGENT_SECRET, trunks, doors: doorsFrom(env, webhookSecret), ...(host ? { calls: host.calls } : {}) };
}

const MAX_BODY = 64 * 1024;
/** Calls remembered, so a repeated delivery is not acted on again. */
const REMEMBERED = 1_000;

async function bodyOf(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const digest = (text: string) => createHash("sha256").update(text).digest();
/** Whether a request carries the server secret. The tunnel that brings OpenAI's webhook here brings everybody else too. */
function fromFlue(request: IncomingMessage, secret: string | undefined): boolean {
  return Boolean(secret) && timingSafeEqual(digest(request.headers.authorization ?? ""), digest(`Bearer ${secret}`));
}

export function sipTestServer(config: SipTestConfig, world: CallWorld, api?: TelnyxApi): { server: Server; stop: (graceMs?: number) => Promise<void> } {
  const taken = new Set<string>();
  const running = new Set<Promise<unknown>>();
  const asked = new Map<string, Promise<DirectCallAnswer>>();
  const stopping = new AbortController();
  /** Calls being decided on, placed or talked on. */
  let active = 0;
  let closing = false;
  const full = () => closing || active >= (config.calls ?? 1);
  const idle = () => !active && !running.size;
  const { doors } = config;
  const telnyx = doors?.telnyx && telnyxDoor(doors, api ?? telnyxApi(doors.telnyx.apiKey), world.log);
  const spent = new Set<string>();
  const onLines = new Map<string, number>();

  const take = async (body: string): Promise<void> => {
    const call = incomingCall(body, config.webhookSecret);
    // OpenAI delivers a webhook again when it is unsure of the first. Across
    // restarts it is OpenAI that holds the line: the first accept or reject wins.
    if (!call || taken.has(call.sessionId)) return;
    taken.add(call.sessionId);
    if (taken.size > REMEMBERED) taken.delete(taken.values().next().value!);
    // A ticket is for one call: whoever reads one on the way cannot use it after us.
    if (call.ticket) {
      if (spent.has(call.ticket)) call.proved = null;
      spent.add(call.ticket);
      if (spent.size > REMEMBERED) spent.delete(spent.values().next().value!);
    }
    // So many at a time: whoever finds our project ID cannot run up more.
    if (full()) {
      const told = await world.control(call.sessionId, "reject", { status_code: 486 });
      world.log("call turned away", { why: closing ? "the server is stopping" : "every line is busy", sip: 486, http: told.status, code: told.code });
      return;
    }
    active += 1;
    try {
      await handleCall(world, config.numbers, call, stopping.signal, TIMES, onLines);
    } finally {
      active -= 1;
    }
  };

  const keep = (work: Promise<unknown>) => {
    const kept = work.catch((error) => world.log("the call failed", { error: String(error) }));
    running.add(kept);
    void kept.finally(() => running.delete(kept));
  };

  /** A call out Flue asks for. It answers once the call is claimed; how it went comes as the call's report. */
  const place = async (body: string): Promise<{ status: number; answer?: DirectCallAnswer }> => {
    const call = directCall(body);
    if (!call) return { status: 400 };
    const before = asked.get(call.key);
    if (before) return { status: 200, answer: await before };
    if (full()) return { status: 200, answer: { placed: false, reason: "The line is busy with another call. Try again when it has ended." } };
    active += 1;
    let placing = false;
    const answer = (async () => {
      try {
        const prepared = await prepareCall(world, call, (carrier) => Boolean(config.trunks[carrier]));
        if (prepared.run) {
          placing = true;
          keep(prepared.run(stopping.signal).finally(() => void (active -= 1)));
        }
        return prepared.answer;
      } finally {
        if (!placing) active -= 1;
      }
    })();
    asked.set(call.key, answer);
    if (asked.size > REMEMBERED) asked.delete(asked.keys().next().value!);
    try {
      return { status: 200, answer: await answer };
    } catch (error) {
      // Convex could not be asked, so nothing was dialled. It may hold the
      // claim all the same, and then the same key is told so.
      asked.delete(call.key);
      throw error;
    }
  };

  const server = createServer(async (request, response) => {
    const answer = (status: number) => response.writeHead(status).end();
    try {
      if (request.method === "GET" && request.url === "/health") return answer(200);
      if (request.method === "POST" && request.url === "/calls") {
        if (!fromFlue(request, config.agentSecret)) return answer(401);
        const asking = await bodyOf(request);
        if (asking === null) return answer(413);
        const told = await place(asking);
        response.writeHead(told.status, { "Content-Type": "application/json" }).end(JSON.stringify(told.answer ?? {}));
        return;
      }
      if (request.method === "POST" && request.url === "/telnyx/calls" && doors?.telnyx && telnyx) {
        const told = await bodyOf(request);
        if (told === null) return answer(413);
        if (!signedByTelnyx(doors.telnyx.publicKey, told, request.headers)) return answer(401);
        answer(200);
        keep(telnyx(told));
        return;
      }
      if (request.method === "POST" && request.url === "/plivo/answer" && doors?.plivo) {
        const told = await bodyOf(request);
        if (told === null) return answer(413);
        const fields = new URLSearchParams(told);
        // Plivo signs the address it called, which is the tunnel's: Host has it.
        if (!signedByPlivo(doors.plivo.authToken, `https://${request.headers.host}${request.url}`, fields, request.headers)) return answer(401);
        response.writeHead(200, { "Content-Type": "application/xml" }).end(plivoAnswer(doors, fields, world.log));
        return;
      }
      if (request.method !== "POST" || request.url !== "/openai/webhook") return answer(404);
      const body = await bodyOf(request);
      if (body === null) return answer(413);
      if (!signedByOpenAI(body, request.headers, config.webhookSecret)) return answer(401);
      // OpenAI gives a delivery a few seconds; the call goes on after it.
      answer(200);
      keep(take(body));
    } catch (error) {
      world.log("a request failed", { path: request.url?.split("?")[0], error: String(error) });
      if (!response.headersSent) answer(request.url === "/calls" ? 503 : 400);
    }
  });

  return {
    server,
    /**
     * Takes no new calls, gives those in progress `graceMs` to finish, then
     * ends them, so none is left talking, and paid for, with nobody behind it.
     * Until then it still answers: whoever rings hears busy, not silence.
     */
    stop: async (graceMs = 0) => {
      closing = true;
      await settled(idle, graceMs);
      stopping.abort();
      server.close();
      await settled(idle);
    },
  };
}
