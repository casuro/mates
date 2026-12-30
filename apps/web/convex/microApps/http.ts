import { httpAction } from "../_generated/server";
import { internal } from "../_generated/api";
import type { WrappedLock } from "../lib/vault";
import type { Id } from "../_generated/dataModel";
import { decryptSecret } from "../lib/keycrypto";
import {
  MAX_AI_MESSAGE_CHARS,
  MAX_AI_MESSAGES,
  MAX_AI_TOKENS,
  MAX_AI_TOTAL_CHARS,
  type AiMessage,
  type AppIdentity,
  type Refusal,
} from "./platform";
import { handleKeyRelay } from "./keyRelay";
import { MAX_DELAY_SECONDS, MAX_PAYLOAD_CHARS, MAX_RETRIES, jobPathProblem } from "./jobs";

// The platform's HTTP API under /api/micro-apps/. Two callers: the gateway, with
// the one shared MICRO_APPS_GATEWAY_SECRET, and an app's own server, with
// its platform token, which Convex keeps only as a sha256. Each space has
// its own token, so a call is known to come from live or from preview. Both are servers, so there
// is no CORS here and no preflight.
//
// The handlers are plain functions over a ctx-like object so tests can
// call them with fakes; registerMicroAppRoutes wraps them in httpAction.
// Nothing here logs a token, a secret or what a request carried.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Run = (reference: any, args: any) => Promise<any>;

export type HandlerDeps = {
  runQuery: Run;
  runMutation: Run;
  runAction: Run;
  /** Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** Defaults to lib/keycrypto's decryptSecret, finding app locks through runQuery. */
  decrypt?: (cipher: string) => Promise<string>;
};

/** Requests larger than this are refused before they are parsed. */
const MAX_BODY_BYTES = 512 * 1024;
const MAX_SLUG_CHARS = 64;
const MAX_CODE_CHARS = 256;
const MAX_STATE_CHARS = 256;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const fail = (status: number, error: string) => json({ error }, status);

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export async function sha256Hex(text: string): Promise<string> {
  return Array.from(await sha256(text), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Constant-time equality. Both sides are hashed first so the comparison
 * runs over equal lengths whatever was sent, and the loop never exits
 * early.
 */
export async function secretsEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1] : null;
}

/** Whether the request carries the gateway's secret. Unset on the server means nobody does. */
async function isGateway(deps: HandlerDeps, request: Request): Promise<boolean> {
  const expected = (deps.env ?? process.env).MICRO_APPS_GATEWAY_SECRET;
  if (!expected) {
    // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
    console.error("[microApps] MICRO_APPS_GATEWAY_SECRET is not set; refusing gateway calls");
    return false;
  }
  const given = bearer(request);
  return given !== null && (await secretsEqual(given, expected));
}

/**
 * The app a request's token names, with the space the token is of, or the
 * response to send instead. A deleted app's token is dead; a paused app is
 * known but may not spend, from either space. An app that was taken down may
 * not from its published copy, which can still be running; its preview may.
 */
export async function authenticateApp(
  deps: HandlerDeps,
  request: Request,
): Promise<{ app: AppIdentity } | { response: Response }> {
  const token = bearer(request);
  if (!token) return { response: fail(401, "Unauthorized") };
  const app = (await deps.runQuery(internal.microApps.platform.appByTokenHash, {
    tokenHash: await sha256Hex(token),
  })) as AppIdentity | null;
  if (!app || app.status === "deleted") return { response: fail(401, "Unauthorized") };
  if (app.status === "paused") return { response: fail(403, "This app is paused") };
  if (app.takenDown && app.space === "live") return { response: fail(403, "This app was taken down") };
  return { app };
}

/** The body as an object, or the response to send instead. */
async function readJson(request: Request): Promise<{ body: Record<string, unknown> } | { response: Response }> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return { response: fail(413, "Request too large") };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { response: fail(400, "Invalid body") };
  }
  if (text.length > MAX_BODY_BYTES) return { response: fail(413, "Request too large") };
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { response: fail(400, "Body must be a JSON object") };
    }
    return { body: parsed as Record<string, unknown> };
  } catch {
    return { response: fail(400, "Invalid JSON body") };
  }
}

const refused = (r: Refusal) => fail(r.status, r.error);

// ---------------------------------------------------------------------------
// Gateway
// ---------------------------------------------------------------------------

type GatewayRoute = {
  appId: Id<"microApps">;
  name: string;
  status: string;
  visibility: string;
  takenDown?: boolean;
  origin: string | null;
  releaseNumber: number | null;
  gatewaySecretCipher: string | null;
  jobPaths?: string[];
  webhooks: string[];
};

/** What builder.previewRoute gives for an app's preview host. */
type PreviewRoute = {
  appId: Id<"microApps">;
  name: string;
  status: string;
  origin: string | null;
  gatewaySecretCipher: string | null;
  trafficCipher: string | null;
  jobPaths?: string[];
  webhooks: string[];
};

const E2B_TRAFFIC_HEADER = "e2b-traffic-access-token";

/** A preview's traffic headers as kept: JSON, or the bare E2B token of a sandbox from before. */
function headersFrom(kept: string): Record<string, string> {
  return kept.startsWith("{") ? (JSON.parse(kept) as Record<string, string>) : { [E2B_TRAFFIC_HEADER]: kept };
}

/** The space a request names, absent meaning live; null for anything else. */
function spaceParam(raw: unknown): "live" | "preview" | null {
  if (raw === undefined || raw === null || raw === "live") return "live";
  return raw === "preview" ? "preview" : null;
}

/**
 * GET /api/micro-apps/route?slug=<slug>[&space=preview]
 *
 * The live answer names its space and has no traffic headers; the preview
 * one is the builder's sandbox, always private, with the headers its
 * address asks for, since the sandbox takes no public traffic
 *. Both secrets are decrypted only here, on the way out.
 */
export async function handleRoute(deps: HandlerDeps, request: Request): Promise<Response> {
  if (!(await isGateway(deps, request))) return fail(401, "Unauthorized");
  const params = new URL(request.url).searchParams;
  const slug = params.get("slug");
  if (!slug || slug.length > MAX_SLUG_CHARS) return fail(400, "slug is required");
  const space = spaceParam(params.get("space"));
  if (!space) return fail(400, "space must be live or preview");
  const decrypt =
    deps.decrypt ??
    ((cipher: string) =>
      decryptSecret(cipher, async (keyId) => (await deps.runQuery(internal.vault.keys.lockRow, { keyId })) as WrappedLock | null));

  const open = async (appId: string, cipher: string | null, what: string): Promise<string | null | Response> => {
    if (!cipher) return null;
    try {
      return await decrypt(cipher);
    } catch {
      // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
      console.error(`[microApps] could not decrypt the ${what} of app ${appId}`);
      return fail(500, "Server error");
    }
  };

  if (space === "preview") {
    const route = (await deps.runQuery(internal.microApps.builder.previewRoute, { slug })) as PreviewRoute | null;
    if (!route) return fail(404, "Not found");
    const gatewaySecret = await open(route.appId, route.gatewaySecretCipher, "preview gateway secret");
    if (gatewaySecret instanceof Response) return gatewaySecret;
    const traffic = await open(route.appId, route.trafficCipher, "preview traffic headers");
    if (traffic instanceof Response) return traffic;
    const trafficHeaders = traffic ? headersFrom(traffic) : null;
    return json({
      appId: route.appId,
      name: route.name,
      space: "preview",
      status: route.status,
      visibility: "private",
      origin: route.origin,
      gatewaySecret,
      trafficHeaders,
      // For a gateway from before trafficHeaders.
      trafficToken: trafficHeaders?.[E2B_TRAFFIC_HEADER] ?? null,
      releaseNumber: null,
      jobPaths: route.jobPaths ?? [],
      webhooks: route.webhooks,
    });
  }

  const route = (await deps.runQuery(internal.microApps.apps.routeForGateway, { slug })) as GatewayRoute | null;
  if (!route) return fail(404, "Not found");
  const gatewaySecret = await open(route.appId, route.gatewaySecretCipher, "gateway secret");
  if (gatewaySecret instanceof Response) return gatewaySecret;
  return json({
    appId: route.appId,
    name: route.name,
    space: "live",
    status: route.status,
    visibility: route.visibility,
    takenDown: route.takenDown === true,
    origin: route.origin,
    gatewaySecret,
    trafficToken: null,
    releaseNumber: route.releaseNumber,
    jobPaths: route.jobPaths ?? [],
    webhooks: route.webhooks,
  });
}

const REPORT_REASONS = new Set(["phishing", "spam", "illegal", "other"]);
const MAX_REPORT_DETAILS = 2000;

/**
 * POST /api/micro-apps/report { slug, reason, details?, contact? }
 *
 * A visitor's report from an app's /_casuro/report page, passed on by the
 * gateway, which rate-limits it. Answers 204 whether or not the app exists,
 * so the page says the same either way.
 */
export async function handleReport(deps: HandlerDeps, request: Request): Promise<Response> {
  if (!(await isGateway(deps, request))) return fail(401, "Unauthorized");
  const read = await readJson(request);
  if ("response" in read) return read.response;
  const { slug, reason, details, contact } = read.body;
  if (typeof slug !== "string" || !slug || slug.length > MAX_SLUG_CHARS || typeof reason !== "string" || !REPORT_REASONS.has(reason)) {
    return fail(400, "slug and reason are required");
  }
  const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
  const route = (await deps.runQuery(internal.microApps.apps.routeForGateway, { slug })) as GatewayRoute | null;
  if (route) {
    await deps.runMutation(internal.microApps.publicApps.recordReport, {
      appId: route.appId,
      reason,
      ...(text(details, MAX_REPORT_DETAILS) ? { details: text(details, MAX_REPORT_DETAILS) } : {}),
      ...(text(contact, 200) ? { contact: text(contact, 200) } : {}),
    });
  }
  return new Response(null, { status: 204 });
}

/**
 * POST /api/micro-apps/handoff.redeem { slug, space, code, state }
 *
 * `state` is the value of the gateway's state cookie in the browser that
 * came back with the code; the code redeems only with the state it was
 * issued for, and only on the space it was issued for.
 */
export async function handleRedeem(deps: HandlerDeps, request: Request): Promise<Response> {
  if (!(await isGateway(deps, request))) return fail(401, "Unauthorized");
  const read = await readJson(request);
  if ("response" in read) return read.response;
  const { slug, code, state } = read.body;
  const space = spaceParam(read.body.space);
  if (
    typeof slug !== "string" || !slug || slug.length > MAX_SLUG_CHARS ||
    typeof code !== "string" || !code || code.length > MAX_CODE_CHARS ||
    typeof state !== "string" || !state || state.length > MAX_STATE_CHARS ||
    !space
  ) {
    return fail(400, "slug, space, code and state are required");
  }
  const redeemed = (await deps.runMutation(internal.microApps.access.redeemHandoff, { slug, space, code, state })) as
    | { visitor: unknown }
    | null;
  if (!redeemed) return fail(404, "Unknown or used code");
  return json({ visitor: redeemed.visitor });
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

/** The messages, model and token limit an app asked for, or why not. */
export function parseAiRequest(
  body: Record<string, unknown>,
): { ok: true; messages: AiMessage[]; model?: string; maxTokens?: number } | { ok: false; error: string } {
  const { messages, model, maxTokens } = body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: "messages must be a non-empty array" };
  }
  if (messages.length > MAX_AI_MESSAGES) {
    return { ok: false, error: `At most ${MAX_AI_MESSAGES} messages` };
  }
  let total = 0;
  const clean: AiMessage[] = [];
  for (const m of messages) {
    const role = (m as { role?: unknown })?.role;
    const content = (m as { content?: unknown })?.content;
    if ((role !== "system" && role !== "user" && role !== "assistant") || typeof content !== "string") {
      return { ok: false, error: "Each message needs a role (system, user or assistant) and string content" };
    }
    if (content.length > MAX_AI_MESSAGE_CHARS) {
      return { ok: false, error: `A message may be at most ${MAX_AI_MESSAGE_CHARS} characters` };
    }
    total += content.length;
    clean.push({ role, content });
  }
  if (total > MAX_AI_TOTAL_CHARS) {
    return { ok: false, error: `Messages may be at most ${MAX_AI_TOTAL_CHARS} characters together` };
  }
  if (model !== undefined && (typeof model !== "string" || !model || model.length > 200)) {
    return { ok: false, error: "model must be a model id" };
  }
  if (
    maxTokens !== undefined &&
    (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1)
  ) {
    return { ok: false, error: "maxTokens must be a positive integer" };
  }
  return {
    ok: true,
    messages: clean,
    ...(model !== undefined ? { model: model as string } : {}),
    ...(maxTokens !== undefined ? { maxTokens: Math.min(maxTokens as number, MAX_AI_TOKENS) } : {}),
  };
}

/** POST /api/micro-apps/ai.complete { messages, model?, maxTokens? } */
export async function handleAiComplete(deps: HandlerDeps, request: Request): Promise<Response> {
  const auth = await authenticateApp(deps, request);
  if ("response" in auth) return auth.response;
  const read = await readJson(request);
  if ("response" in read) return read.response;
  const parsed = parseAiRequest(read.body);
  if (!parsed.ok) return fail(400, parsed.error);

  const result = (await deps.runAction(internal.microApps.platform.completeAi, {
    appId: auth.app.appId,
    space: auth.app.space,
    organizationId: auth.app.organizationId,
    userId: auth.app.createdBy,
    messages: parsed.messages,
    ...(parsed.model !== undefined ? { model: parsed.model } : {}),
    ...(parsed.maxTokens !== undefined ? { maxTokens: parsed.maxTokens } : {}),
  })) as { ok: true; text: string } | Refusal;
  if (!result.ok) return refused(result);
  return json({ text: result.text });
}

/** The job an app asked to enqueue, or why not. `in` is seconds from now. */
export function parseEnqueueRequest(
  body: Record<string, unknown>,
): { ok: true; path: string; payload?: string; delaySeconds?: number; retries?: number } | { ok: false; error: string } {
  const { path, payload, retries } = body;
  const delay = body.in;
  if (typeof path !== "string") return { ok: false, error: "path is required" };
  const problem = jobPathProblem(path);
  if (problem) return { ok: false, error: problem };
  if (payload !== undefined && typeof payload !== "string") return { ok: false, error: "payload must be JSON text" };
  if (typeof payload === "string") {
    if (payload.length > MAX_PAYLOAD_CHARS) return { ok: false, error: `A payload is at most ${MAX_PAYLOAD_CHARS} characters of JSON` };
    try {
      JSON.parse(payload);
    } catch {
      return { ok: false, error: "payload must be JSON text" };
    }
  }
  if (delay !== undefined && (typeof delay !== "number" || !Number.isFinite(delay) || delay < 0 || delay > MAX_DELAY_SECONDS)) {
    return { ok: false, error: `in is seconds from now, from 0 to ${MAX_DELAY_SECONDS} (30 days)` };
  }
  if (retries !== undefined && (typeof retries !== "number" || !Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES)) {
    return { ok: false, error: `retries is a whole number from 0 to ${MAX_RETRIES}` };
  }
  return {
    ok: true,
    path,
    ...(typeof payload === "string" ? { payload } : {}),
    ...(typeof delay === "number" ? { delaySeconds: delay } : {}),
    ...(typeof retries === "number" ? { retries } : {}),
  };
}

/** POST /api/micro-apps/jobs.enqueue { path, payload?, in?, retries? } */
export async function handleJobsEnqueue(deps: HandlerDeps, request: Request): Promise<Response> {
  const auth = await authenticateApp(deps, request);
  if ("response" in auth) return auth.response;
  const read = await readJson(request);
  if ("response" in read) return read.response;
  const parsed = parseEnqueueRequest(read.body);
  if (!parsed.ok) return fail(400, parsed.error);
  const result = (await deps.runMutation(internal.microApps.jobs.enqueueFromApp, {
    appId: auth.app.appId,
    space: auth.app.space,
    path: parsed.path,
    ...(parsed.payload !== undefined ? { payload: parsed.payload } : {}),
    ...(parsed.delaySeconds !== undefined ? { delaySeconds: parsed.delaySeconds } : {}),
    ...(parsed.retries !== undefined ? { retries: parsed.retries } : {}),
  })) as { ok: true; id: string } | Refusal;
  if (!result.ok) return refused(result);
  return json({ id: result.id });
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** One handler, wrapped so an unexpected throw is a 500 that says nothing. */
function route(name: string, handle: (deps: HandlerDeps, request: Request) => Promise<Response>) {
  return httpAction(async (ctx, request) => {
    try {
      return await handle(ctx, request);
    } catch {
      // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
      console.error(`[microApps] ${name} failed`);
      return fail(500, "Server error");
    }
  });
}

export function registerMicroAppRoutes(http: {
  route: (opts: { path: string; method: string; handler: unknown }) => void;
}) {
  http.route({ path: "/api/micro-apps/route", method: "GET", handler: route("route", handleRoute) });
  http.route({
    path: "/api/micro-apps/handoff.redeem",
    method: "POST",
    handler: route("handoff.redeem", handleRedeem),
  });
  http.route({
    path: "/api/micro-apps/report",
    method: "POST",
    handler: route("report", handleReport),
  });
  http.route({
    path: "/api/micro-apps/ai.complete",
    method: "POST",
    handler: route("ai.complete", handleAiComplete),
  });
  http.route({
    path: "/api/micro-apps/jobs.enqueue",
    method: "POST",
    handler: route("jobs.enqueue", handleJobsEnqueue),
  });
  http.route({
    path: "/api/micro-apps/key.relay",
    method: "POST",
    handler: route("key.relay", handleKeyRelay),
  });
}
