import { ConvexError, v } from "convex/values";
import { action, httpAction, internalMutation, internalQuery, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { spendBlockedReason } from "../billing/credits";
import { buildFailure, buildSettlement, startCostEvent, type ProviderUsage } from "../lib/ai/costLedger";
import { isRouter } from "../lib/ai/catalog";
import { cacheBreakpoint, forModel, routeCall, type AiMessage } from "../lib/ai/client";
import { costSite } from "../lib/ai/costSites";
import { modelRejectionReason, readAllowedById, savedModel } from "../lib/ai/modelAccess";
import { familyOf, newestOfFamilies } from "../lib/ai/newestModels";
import { MODEL_CALLER } from "../lib/instance";
import { serverSecret } from "../lib/serverSecret";
import { getGroup, groupKeyOf } from "../lib/ai/registry";
import { registryRow, siteFit } from "../lib/ai/routable";
import { BUILDER_SITE } from "../microApps/builderModel";
import { isActiveMember } from "./index";

// The AI behind Wingmate in the Mac app: the app's helper
// looks at the screen and asks here what to do next. The address speaks OpenAI's chat completions, so the helper
// needs nothing of its own for it. `open` gives the signed-in person a token that is good for this address alone,
// for an hour; every request looks again whether they are a member and can pay, and is one row on the cost ledger.
//
// The builder of an app on this Mac (apps/desktop/electron/local-apps/cloud-agent.cjs) asks at the same address, under a
// name and a token of its own (`openBuilder`): any model the organization allows it, with tools, on the site of the
// builder in the cloud.
//
// The token is signed and not stored: it names a person, an organization and the model picked, and nothing in it is secret.

export const PLANNER = "mates/mac-planner";
export const QUICK = "mates/mac-quick";
export const BUILDER = "mates/mac-builder";
const QUICK_MODEL = "anthropic/claude-haiku-5.5";
/** Used while it is served, and on a deployment whose registry has not been read yet. */
const DEFAULT = { id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra" };

// ---- the models ----

/**
 * Makers whose models point at a screen in its pixels, as the helper reads them. Gemini and Qwen point on a grid of 1000 and
 * would click beside everything; the catalog's other makers have not been tried.
 */
const MAKERS = new Set(["anthropic", "openai"]);
/** On top of the answer, for a model that always thinks: thinking is paid from the same `max_tokens`. */
const THINKING_TOKENS = 4_000;

/**
 * What a person may have Wingmate plan with, the default first: of the makers above, the newest of each family
 * (lib/ai/newestModels.ts) that sees pictures, answers in text alone and says how little it can think.
 */
function plannersOf(rows: Doc<"aiModels">[]): { id: string; name: string }[] {
  const fits = (row: Doc<"aiModels">) =>
    MAKERS.has(row.provider) && row.inputModalities.includes("image") && row.outputModalities.join() === "text" && !!row.lowestEffort && row.price1mInput > 0;
  const listed = newestOfFamilies(rows.filter(fits)).map((row) => ({ id: row.modelId, name: row.name.replace(/^[^:]+: /, "") }));
  const first = rows.some((row) => row.modelId === DEFAULT.id) || !listed.length
    ? DEFAULT
    : listed.find((model) => familyOf(model.id) === familyOf(DEFAULT.id)) ?? listed[0];
  return [first, ...listed.filter((model) => model.id !== first.id)];
}
const readPlanners = async (ctx: Pick<QueryCtx, "db">) => plannersOf(await ctx.db.query("aiModels").collect());
const modelRow = (ctx: Pick<QueryCtx, "db">, id: string) => ctx.db.query("aiModels").withIndex("by_model", (q) => q.eq("modelId", id)).first();

/** The models to pick from, the default first. */
export const models = query({ args: {}, handler: async (ctx): Promise<{ id: string; name: string }[]> => await readPlanners(ctx) });

/** The model picked when it is on the list; the newer one of its family when that took its place; else the default. */
export const pick = internalQuery({
  args: { model: v.optional(v.string()) },
  handler: async (ctx, { model }): Promise<string> => {
    const list = await readPlanners(ctx);
    if (!model || !(await modelRow(ctx, model))) return list[0].id;
    return (list.find(({ id }) => id === model) ?? list.find(({ id }) => familyOf(id) === familyOf(model)) ?? list[0]).id;
  },
});

const PATH = "/api/mac-ai/v1";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const TOKEN_MS = 60 * 60_000;
const TIMEOUT_MS = 90_000;
/** One screen is some 300 KB; a request holds one or a few. */
const MAX_BODY = 8_000_000;
const MAX_MESSAGES = 40;
const MAX_TOKENS = 2_000;
/** A builder's turn: a long conversation of tool calls, and whole files as answers. An action may take ten minutes. */
const BUILDS = { timeoutMs: 540_000, messages: 1_000, tools: 40, tokens: 32_000 };
const EFFORTS = ["off", "minimal", "low", "medium", "high"];

// ---- the token ----

type Holder = { organizationId: Id<"organizations">; userId: Id<"users">; model?: string; expiresAt: number; build?: { effort?: string; routed?: true } };

const bytes = (text: string) => new TextEncoder().encode(text);
const toBase64 = (data: Uint8Array) => btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64 = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Signed with the servers' shared secret, under a word that keeps it from meaning anything elsewhere. */
async function signingKey(): Promise<CryptoKey> {
  const secret = serverSecret();
  if (!secret) throw new Error("FLUE_AGENT_SECRET is not configured");
  return await crypto.subtle.importKey("raw", bytes(`mac-ai\n${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function makeToken(holder: Holder): Promise<string> {
  const said = toBase64(bytes(JSON.stringify(holder)));
  return `${said}.${toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(), bytes(said))))}`;
}

/** Who a request is from, or null when its token is not ours, was changed or is over. */
async function holderOf(request: Request): Promise<Holder | null> {
  const [, said, signature] = /^Bearer ([\w-]+)\.([\w-]+)$/i.exec(request.headers.get("authorization") ?? "") ?? [];
  if (!said) return null;
  const key = await signingKey();
  try {
    if (!(await crypto.subtle.verify("HMAC", key, fromBase64(signature), bytes(said)))) return null;
    const holder = JSON.parse(new TextDecoder().decode(fromBase64(said))) as Holder;
    return holder.expiresAt > Date.now() ? holder : null;
  } catch {
    return null;
  }
}

/** For the Mac app: where its helper finds the AI, for the next hour, paid by the organization open there. */
export const open = action({
  args: { organizationId: v.id("organizations"), model: v.optional(v.string()) },
  handler: async (ctx, { organizationId, model }): Promise<{ baseUrl: string; token: string; planner: string; quick: string; expiresAt: number }> => {
    const caller: { userId: Id<"users">; blocked?: string } | null = await ctx.runQuery(internal.mates.index.voiceMemberCaller, { organizationId });
    if (!caller) throw new ConvexError("You cannot use this organization");
    if (caller.blocked) throw new ConvexError(`${caller.blocked}. Credits are managed under Settings > Billing.`);
    const picked: string = await ctx.runQuery(internal.mates.mac.pick, { model });
    const expiresAt = Date.now() + TOKEN_MS;
    return {
      baseUrl: `${process.env.CONVEX_SITE_URL}${PATH}`,
      token: await makeToken({ organizationId, userId: caller.userId, model: picked, expiresAt }),
      planner: PLANNER,
      quick: QUICK,
      expiresAt,
    };
  },
});

/**
 * For the builder of an app on a Mac: the same for one turn of it, on the model picked. Casuro Auto decides here, by the
 * message the turn answers, and its question is billed with the builder. `contextLength`: how much the model can read.
 */
export const openBuilder = action({
  args: { organizationId: v.id("organizations"), model: v.string(), effort: v.optional(v.string()), task: v.string() },
  handler: async (ctx, { organizationId, model: picked, effort, task }): Promise<{ baseUrl: string; token: string; name: string; runs: string; contextLength?: number; expiresAt: number }> => {
    const caller: { userId: Id<"users">; blocked?: string } | null = await ctx.runQuery(internal.mates.index.voiceMemberCaller, { organizationId });
    if (!caller) throw new ConvexError("You cannot use this organization");
    if (caller.blocked) throw new ConvexError({ code: "credits", message: `${caller.blocked}. Credits are managed under Settings > Billing.` });
    const model = savedModel(picked);
    const refusal: string | null = await ctx.runQuery(internal.mates.mac.builderRefusal, { organizationId, model });
    if (refusal) throw new ConvexError(refusal);
    const routed = isRouter(model);
    const { userId } = caller;
    const runs = routed
      ? await routeCall(ctx, { siteKey: BUILDER_SITE, messages: [{ role: "user", content: task }] }, organizationId, { ownerType: "organization", organizationId, userId })
      : model;
    const contextLength: number | null = await ctx.runQuery(internal.mates.mac.contextOf, { model: runs });
    const expiresAt = Date.now() + TOKEN_MS;
    const thinks = effort && EFFORTS.includes(effort) ? effort : undefined;
    return {
      baseUrl: `${process.env.CONVEX_SITE_URL}${PATH}`,
      token: await makeToken({ organizationId, userId, model: runs, expiresAt, build: routed ? { effort: "off", routed: true } : thinks ? { effort: thinks } : {} }),
      name: BUILDER,
      runs,
      ...(contextLength ? { contextLength } : {}),
      expiresAt,
    };
  },
});

/** Why the builder may not run on this model here, or null. */
export const builderRefusal = internalQuery({
  args: { organizationId: v.id("organizations"), model: v.string() },
  handler: async (ctx, { organizationId, model }): Promise<string | null> =>
    modelRejectionReason(await readAllowedById(ctx, organizationId), siteFit(BUILDER_SITE), model),
});
export const contextOf = internalQuery({
  args: { model: v.string() },
  handler: async (ctx, { model }): Promise<number | null> => (await registryRow(ctx, model))?.contextLength ?? null,
});

type Begun = { refused: "member" | "credits"; why?: string } | { refused?: undefined; model: string; effort: string; blind?: boolean; most?: number };
/** Looks whether this person may make one more call and what it runs on, and opens its row: one trip, since somebody is waiting. */
export const begin = internalMutation({
  args: { organizationId: v.id("organizations"), userId: v.id("users"), name: v.union(v.literal(PLANNER), v.literal(QUICK), v.literal(BUILDER)), picked: v.optional(v.string()), routed: v.optional(v.boolean()), callId: v.string() },
  handler: async (ctx, { organizationId, userId, name, picked, routed, callId }): Promise<Begun> => {
    if (!(await isActiveMember(ctx, organizationId, userId))) return { refused: "member" };
    const why = await spendBlockedReason(ctx, organizationId, userId);
    if (why) return { refused: "credits", why };
    let model = name === QUICK ? QUICK_MODEL : picked ?? DEFAULT.id;
    let row = await modelRow(ctx, model);
    if (!row && name === PLANNER) {
      // Withdrawn since the token was made, or a token that names none.
      model = (await readPlanners(ctx))[0].id;
      row = await modelRow(ctx, model);
    }
    const siteKey = name === BUILDER ? BUILDER_SITE : name === PLANNER ? "mac.planner" : "mac.quick";
    await startCostEvent(ctx, {
      idempotencyKey: callId,
      occurredAt: Date.now(),
      ownerType: "organization",
      organizationId,
      userId,
      siteKey,
      costCategory: name === BUILDER ? getGroup(groupKeyOf(siteKey))?.costCategory ?? "Apps" : costSite(siteKey).costCategory,
      recordedBy: "core",
      provider: "openrouter",
      model,
      unit: "tokens",
      correlationId: callId,
      ...(routed ? { routed: true } : {}),
    });
    if (name === BUILDER) {
      return { model, effort: row?.supportsReasoning ? row.lowestEffort ?? "" : "", blind: !row?.inputModalities.includes("image"), ...(row?.maxCompletionTokens ? { most: row.maxCompletionTokens } : {}) };
    }
    return { model, effort: row?.lowestEffort ?? "none" };
  },
});

// ---- the address ----

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
const fail = (status: number, code: string, message: string, headers?: Record<string, string>) =>
  json({ error: { message, type: status >= 500 ? "server_error" : "invalid_request_error", code } }, status, headers);
const NOT_YOU = "This token is not valid any more. Ask for a new one.";
const BUSY = "The AI did not answer. Try again in a moment.";

/** A message as OpenAI has it: text, or text and pictures sent with it. Null when it is neither. A picture somewhere on the web is refused. */
function messageOf(value: unknown): AiMessage | null {
  const { role, content } = (value ?? {}) as { role?: unknown; content?: unknown };
  if (role !== "system" && role !== "user" && role !== "assistant") return null;
  if (typeof content === "string") return { role, content };
  if (!Array.isArray(content)) return null;
  const parts: Record<string, unknown>[] = [];
  for (const part of content as ({ type?: unknown; text?: unknown; image_url?: { url?: unknown } } | null)[]) {
    const url = part?.image_url?.url;
    if (part?.type === "text" && typeof part.text === "string") parts.push({ type: "text", text: part.text });
    else if (part?.type === "image_url" && typeof url === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(url)) parts.push({ type: "image_url", image_url: { url } });
    else return null;
  }
  return { role, content: parts };
}

type Asked = { name: typeof PLANNER | typeof QUICK | typeof BUILDER; stream: boolean; bodyFor: (begun: { model: string; effort: string; blind?: boolean; most?: number }) => Record<string, unknown> };

/** A message of a builder's conversation: also an answer that calls tools, and what a tool gave back. Made anew from what is known of each. */
function builderMessageOf(value: unknown): AiMessage | null {
  const { role, content, tool_calls, tool_call_id, reasoning_details } = (value ?? {}) as Record<string, unknown>;
  if (role === "tool") {
    return typeof content === "string" && typeof tool_call_id === "string" ? ({ role, content, tool_call_id } as unknown as AiMessage) : null;
  }
  const plain = messageOf(value);
  if (!plain || role !== "assistant") return plain;
  if (tool_calls !== undefined && !Array.isArray(tool_calls)) return null;
  const calls = ((tool_calls ?? []) as ({ id?: unknown; function?: { name?: unknown; arguments?: unknown } } | null)[]).map((call) => ({
    id: call?.id, type: "function", function: { name: call?.function?.name, arguments: call?.function?.arguments },
  }));
  if (calls.some((c) => typeof c.id !== "string" || typeof c.function.name !== "string" || typeof c.function.arguments !== "string")) return null;
  return { ...plain, ...(calls.length ? { tool_calls: calls } : {}), ...(Array.isArray(reasoning_details) ? { reasoning_details } : {}) } as AiMessage;
}

/** For a model that cannot see, a picture is a word that says so; the provider would refuse the whole request. */
const unseen = (m: AiMessage): AiMessage =>
  typeof m.content === "string" ? m : { ...m, content: m.content.map((part) => (part.type === "image_url" ? { type: "text", text: "(A picture. You cannot see pictures.)" } : part)) };
/** The cache is written up to here, so the next step pays only for what is new. */
function marked(m: AiMessage): AiMessage {
  if (typeof m.content === "string") return m.content ? { ...m, content: [cacheBreakpoint(m.content)] } : m;
  const last = m.content.at(-1);
  return last?.type === "text" ? { ...m, content: [...m.content.slice(0, -1), cacheBreakpoint(last.text as string)] } : m;
}

function readBuild(asked: Record<string, unknown>, effort?: string): Asked | string {
  const { messages: given, tools: offered = [] } = asked;
  if (!Array.isArray(given) || !given.length || given.length > BUILDS.messages) return `Send 1 to ${BUILDS.messages} messages.`;
  const messages = given.map(builderMessageOf);
  if (!messages.every((m) => m !== null)) return "A message could not be read.";
  if (!Array.isArray(offered) || offered.length > BUILDS.tools) return `Send at most ${BUILDS.tools} tools.`;
  // Functions of the caller alone: nothing here may switch on a tool of the provider's.
  const tools = (offered as ({ function?: { name?: unknown; description?: unknown; parameters?: unknown } } | null)[]).map((t) => ({
    type: "function", function: { name: t?.function?.name, description: t?.function?.description, parameters: t?.function?.parameters },
  }));
  if (tools.some((t) => typeof t.function.name !== "string")) return "Each tool needs a name.";
  const stream = asked.stream === true;
  return {
    name: BUILDER,
    stream,
    bodyFor: ({ model, effort: least, blind, most }) => {
      const thinks = !least ? "" : effort === "off" ? least : effort ?? "";
      const sent = blind ? messages.map(unseen) : messages;
      return {
        model,
        messages: forModel(model, sent.map((m, i) => (m.role === "system" || i === sent.length - 1 ? marked(m) : m))),
        ...(tools.length ? { tools } : {}),
        max_tokens: Math.min(BUILDS.tokens, most ?? BUILDS.tokens),
        stream,
        ...(thinks ? { reasoning: { effort: thinks } } : {}),
        usage: { include: true },
      };
    },
  };
}

/** The request as it goes on, made anew from the few things a caller has a say in; or what is wrong with it. */
function readRequest(value: unknown, build: Holder["build"]): Asked | string {
  const asked = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  // Each token opens its own side alone.
  if (build) return asked.model === BUILDER ? readBuild(asked, build.effort) : `The model must be ${BUILDER}.`;
  const name = asked.model;
  if (name !== PLANNER && name !== QUICK) return `The model must be ${PLANNER} or ${QUICK}.`;
  if (!Array.isArray(asked.messages) || !asked.messages.length || asked.messages.length > MAX_MESSAGES) return `Send 1 to ${MAX_MESSAGES} messages.`;
  const messages = asked.messages.map(messageOf);
  if (!messages.every((m) => m !== null)) return "Each message needs a role, and text or pictures as data.";
  const stream = asked.stream === true;
  const number = (n: unknown, low: number, high: number, or: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : or);
  return {
    name,
    stream,
    bodyFor: ({ model, effort }) => ({
      model,
      // The rules come first and are the same at every step, so they are read from the cache: marked for Claude, by itself elsewhere.
      messages: forModel(model, messages.map((m) => (m.role === "system" && typeof m.content === "string" && name === PLANNER ? { ...m, content: [cacheBreakpoint(m.content)] } : m))),
      max_tokens: Math.floor(number(asked.max_tokens, 1, MAX_TOKENS, 600)) + (effort === "none" ? 0 : THINKING_TOKENS),
      stream,
      reasoning: { effort },
      usage: { include: true },
    }),
  };
}

type Settled = { usage?: ProviderUsage | null; id?: unknown } | { error: string };
type Deps = Pick<ActionCtx, "runMutation">;

export async function complete(ctx: Deps, request: Request): Promise<Response> {
  const holder = await holderOf(request);
  if (!holder) return fail(401, "invalid_api_key", NOT_YOU);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return fail(413, "too_large", "This request is too large.");
  const text = await request.text();
  if (text.length > MAX_BODY) return fail(413, "too_large", "This request is too large.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail(400, "invalid_json", "This request is not JSON.");
  }
  const asked = readRequest(value, holder.build);
  if (typeof asked === "string") return fail(400, "invalid_request", asked);
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not configured");

  const callId = crypto.randomUUID();
  const { organizationId, userId } = holder;
  const begun: Begun = await ctx.runMutation(internal.mates.mac.begin, { organizationId, userId, name: asked.name, picked: holder.model, ...(holder.build?.routed ? { routed: true } : {}), callId });
  if (begun.refused === "member") return fail(401, "invalid_api_key", NOT_YOU);
  if (begun.refused) return fail(402, "insufficient_quota", `${begun.why}. Credits are managed under Settings > Billing.`);

  const { model } = begun;

  /** Never fails the answer for the bookkeeping: a row left open is closed by the ledger's own sweep. */
  const settle = async (end: Settled) => {
    try {
      await ctx.runMutation(internal.lib.ai.costLedger.settle, {
        idempotencyKey: callId,
        settledAt: Date.now(),
        ...("error" in end
          ? { status: "failed" as const, ...buildFailure(end) }
          : { status: "completed" as const, ...buildSettlement({ model, usage: end.usage }), ...(typeof end.id === "string" ? { providerRequestId: end.id } : {}) }),
      });
    } catch (error) {
      // eslint-disable-next-line no-console -- the deployment's log is where an operator finds a row that did not settle
      console.error("[mac-ai] a row could not be settled", error);
    }
  };

  let answer: Response;
  try {
    answer = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", ...(MODEL_CALLER && { "X-Title": `${MODEL_CALLER.name} ${holder.build ? "app builder" : "on a Mac"}` }) },
      body: JSON.stringify(asked.bodyFor(begun)),
      signal: AbortSignal.timeout(holder.build ? BUILDS.timeoutMs : TIMEOUT_MS),
    });
    if (!answer.ok || !answer.body) {
      await settle({ error: `HTTP ${answer.status} ${(await answer.text().catch(() => "")).slice(0, 300)}` });
      const after = answer.headers.get("retry-after");
      return answer.status === 429 ? fail(429, "rate_limited", BUSY, after ? { "Retry-After": after } : {}) : fail(502, "upstream", BUSY);
    }
    if (!asked.stream) {
      const body = (await answer.json()) as { id?: unknown; usage?: ProviderUsage; error?: unknown };
      if (body.error) {
        await settle({ error: JSON.stringify(body.error).slice(0, 300) });
        return fail(502, "upstream", BUSY);
      }
      await settle(body);
      return json({ ...body, model: asked.name });
    }
  } catch (error) {
    await settle({ error: error instanceof Error ? error.message : String(error) });
    return fail(502, "upstream", BUSY);
  }
  return new Response(passOn(answer.body, settle), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
}

/**
 * The provider's stream, handed on as it comes. What the call cost is in its last event, so it is read to its end
 * also when the helper has stopped listening, which it does whenever the person says stop.
 */
function passOn(from: ReadableStream<Uint8Array>, settle: (end: Settled) => Promise<void>): ReadableStream<Uint8Array> {
  let listening = true;
  return new ReadableStream<Uint8Array>({
    async start(to) {
      const send = (text: string) => {
        if (listening) to.enqueue(bytes(text));
      };
      let usage: ProviderUsage | undefined, id: unknown, error = "", rest = "";
      const line = (text: string) => {
        if (text.startsWith("data: {")) {
          try {
            const event = JSON.parse(text.slice(6)) as { id?: unknown; usage?: ProviderUsage; error?: unknown };
            id ??= event.id;
            usage = event.usage ?? usage;
            if (event.error) {
              error = JSON.stringify(event.error).slice(0, 300);
              return send(`data: ${JSON.stringify({ error: { message: BUSY, type: "server_error", code: "upstream" } })}\n`);
            }
          } catch {
            // Not an event of its own: handed on as it is.
          }
        }
        send(`${text}\n`);
      };
      try {
        const reader = from.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop() ?? "";
          lines.forEach(line);
          if (done) break;
        }
        if (rest) line(rest);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        send(`data: ${JSON.stringify({ error: { message: BUSY, type: "server_error", code: "upstream" } })}\n\n`);
      }
      // A stream that broke after its price was said has still cost that.
      await settle(error && !usage ? { error } : { usage, id });
      if (listening) to.close();
    },
    cancel() {
      listening = false;
    },
  });
}

export async function names(request: Request): Promise<Response> {
  if (!(await holderOf(request))) return fail(401, "invalid_api_key", NOT_YOU);
  return json({ object: "list", data: [PLANNER, QUICK].map((id) => ({ id, object: "model", created: 0, owned_by: "casuro" })) });
}

/** An unexpected throw is a 500 that says nothing. */
const route = (handle: (ctx: Deps, request: Request) => Promise<Response>) =>
  httpAction(async (ctx, request) => {
    try {
      return await handle(ctx, request);
    } catch (error) {
      // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
      console.error("[mac-ai] failed", error);
      return fail(500, "server_error", "Something went wrong. Try again in a moment.");
    }
  });

export function registerMacAiRoutes(http: { route: (opts: { path: string; method: string; handler: unknown }) => void }) {
  http.route({ path: `${PATH}/chat/completions`, method: "POST", handler: route(complete) });
  http.route({ path: `${PATH}/models`, method: "GET", handler: route((_ctx, request) => names(request)) });
}
