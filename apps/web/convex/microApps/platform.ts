import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { aiComplete, type AiCompleteArgs, type AiCompleteResult, type AiResolveCtx } from "../lib/ai/client";
import { buildSettlement } from "../lib/ai/costLedger";
import { MODEL_CATALOG, getCatalogModel } from "../lib/ai/catalog";
import { OFFERS_ROUTER } from "../lib/ai/editionModels";
import { modelRejectionReason, readAllowedById } from "../lib/ai/modelAccess";
import { CASURO_AUTO } from "../lib/ai/routing";
import { siteFit } from "../lib/ai/routable";
import { assertUserCanSpend } from "../billing/credits";
import { microAppsEnabled } from "./flag";
import { utcDay, type Space } from "./usage";
import { PRODUCT_NAME } from "../lib/product";

// The work behind the platform routes an app calls (microApps/http.ts):
// AI through the registry and the cost ledger. The
// app is untrusted code that holds a token, so everything it asks for is
// capped here, and what it spends lands on its organization's bill under
// the person who created it (billing/credits.ts).
//
// Request handling is written as plain functions over a ctx-like object
// so tests can drive it without Convex's runtime; the registered
// functions below only wrap them. Nothing here logs a token, a secret or
// what an app sent or got back.

/** The site every app model call is billed and resolved under. */
export const APPS_AI_SITE = "apps.ai";

// The daily caps live with the counters (usage.ts); exported here too for callers that knew them here.
export { DEFAULT_DAILY_AI_MICROS, DEFAULT_DAILY_PREVIEW_AI_MICROS } from "./usage";

// The caps on one AI request. An app's model calls are a back office
// feature, not a chat product, so these leave room for longer
// conversations without becoming one.
export const MAX_AI_MESSAGES = 50;
export const MAX_AI_MESSAGE_CHARS = 32_000;
export const MAX_AI_TOTAL_CHARS = 200_000;
export const MAX_AI_TOKENS = 4096;
export const DEFAULT_AI_TOKENS = 1024;

/**
 * What the routes need to know about the app a token names, and which of
 * its two spaces the token is (each has its own token). Never the
 * token's hash or infrastructure.
 */
export type AppIdentity = {
  appId: Id<"microApps">;
  organizationId: Id<"organizations">;
  createdBy: Id<"users">;
  name: string;
  slug: string;
  status: "draft" | "live" | "paused" | "deleted";
  takenDown: boolean;
  space: Space;
};

/** A refusal the route turns into a status code. */
export type Refusal = { ok: false; status: 400 | 402 | 403 | 429 | 502; error: string };

export type AiMessage = { role: "system" | "user" | "assistant"; content: string };

export type AiRequest = {
  appId: Id<"microApps">;
  /** Absent: live. */
  space?: Space;
  messages: AiMessage[];
  model?: string;
  maxTokens?: number;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Run = (reference: any, args: any) => Promise<any>;
export type PlatformCtx = { runQuery: Run; runMutation: Run };

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/**
 * The app a platform token belongs to, by the token's sha256, and the
 * space it is the token of: the live token's hash is `tokenHash`, the
 * preview token's `previewTokenHash`. An app whose organization is outside
 * the flag (microApps/flag.ts) is not found, so turning Apps off stops its
 * apps spending too.
 */
export const appByTokenHash = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }): Promise<AppIdentity | null> => {
    let space: Space = "live";
    let app = await ctx.db
      .query("microApps")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
      .first();
    if (!app) {
      space = "preview";
      app = await ctx.db
        .query("microApps")
        .withIndex("by_preview_token_hash", (q) => q.eq("previewTokenHash", tokenHash))
        .first();
    }
    if (!app || !microAppsEnabled(app.organizationId)) return null;
    return {
      space,
      appId: app._id,
      organizationId: app.organizationId,
      createdBy: app.createdBy,
      name: app.name,
      slug: app.slug,
      status: app.status,
      takenDown: Boolean(app.takenDown),
    };
  },
});

/**
 * Whether the app's creator may make another metered call, as every other
 * model path asks before it spends (assertUserCanSpend).
 */
export const ownerCanSpend = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<{ ok: true } | { ok: false; reason: string }> => {
    const app = await ctx.db.get(appId);
    if (!app) return { ok: false, reason: "App not found" };
    try {
      await assertUserCanSpend(ctx, app.organizationId, app.createdBy);
      return { ok: true };
    } catch (error) {
      if (error instanceof ConvexError) {
        return { ok: false, reason: typeof error.data === "string" ? error.data : "Out of credits" };
      }
      throw error;
    }
  },
});

/**
 * Why the organization does not let an app run this model, or null. The
 * same rule as every other place a person names a model
 * (lib/ai/modelAccess.ts), held to what the apps.ai site requires.
 */
export const modelRefusal = internalQuery({
  args: { organizationId: v.id("organizations"), model: v.string() },
  handler: async (ctx, { organizationId, model }): Promise<string | null> => {
    const allowed = await readAllowedById(ctx, organizationId);
    return modelRejectionReason(allowed, siteFit(APPS_AI_SITE), model);
  },
});

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

type Complete = (ctx: AiResolveCtx, args: AiCompleteArgs) => Promise<AiCompleteResult<unknown>>;

/** What a call cost, in the ledger's micro-dollars: stated by the provider, else priced from the catalog. */
export function costMicrosOf(result: Pick<AiCompleteResult<unknown>, "model" | "usage">): number {
  const settlement = buildSettlement({ model: result.model, usage: result.usage });
  return "costMicros" in settlement ? settlement.costMicros : 0;
}

// Tokens are estimated from characters for the reservation. English runs
// near four characters a token; three, plus a little per message for the
// role markers, leans to the dear side, and the settlement corrects it.
const CHARS_PER_TOKEN = 3;
const TOKENS_PER_MESSAGE = 8;

/** The dearest per-token prices in the catalog: what a call that names no model, or the router, could cost at most. */
const DEAREST = MODEL_CATALOG.filter((m) => !m.router).reduce(
  (most, m) => ({ input: Math.max(most.input, m.costPer1MInput), output: Math.max(most.output, m.costPer1MOutput) }),
  { input: 0, output: 0 },
);

/**
 * The most a call can cost, in micro-dollars, before it is made: the
 * model's catalog price (USD per million tokens is micro-dollars per
 * token) for the request's input, estimated from its characters, and for
 * all of `maxTokens`. Without a model, or with casuro/auto, the registry
 * or the router picks one, so the dearest catalog price is assumed.
 */
export function worstCaseMicros(model: string | undefined, messages: AiMessage[], maxTokens: number): number {
  const named = model ? getCatalogModel(model) : undefined;
  const price = named && !named.router ? { input: named.costPer1MInput, output: named.costPer1MOutput } : DEAREST;
  const chars = messages.reduce((n, m) => n + m.content.length, 0);
  const inputTokens = Math.ceil(chars / CHARS_PER_TOKEN) + TOKENS_PER_MESSAGE * messages.length;
  return Math.ceil(inputTokens * price.input + maxTokens * price.output);
}

/** Whether an error from aiComplete is the provider saying slow down. */
function isRateLimited(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /: 429 /.test(message);
}

/**
 * One model call for an app, in order: the owner's balance, the model the
 * app named, a reservation of the call's worst case under the space's
 * daily cap (usage.reserveAi), then the call, and the reservation settled
 * to what it cost (to nothing when it failed). A model the catalog does
 * not know is refused before any lookup, so a typo never falls through to
 * a default the app did not ask for.
 */
export async function completeForApp(
  ctx: PlatformCtx,
  request: AiRequest & { organizationId: Id<"organizations">; userId: Id<"users"> },
  deps: { complete?: Complete } = {},
): Promise<{ ok: true; text: string } | Refusal> {
  const call = deps.complete ?? (aiComplete as Complete);
  const space: Space = request.space ?? "live";

  const standing = (await ctx.runMutation(internal.microApps.platform.ownerCanSpend, {
    appId: request.appId,
  })) as { ok: true } | { ok: false; reason: string };
  if (!standing.ok) return { ok: false, status: 402, error: standing.reason };

  // An app that names the router where there is none is answered as one that names no model.
  if (request.model === CASURO_AUTO && !OFFERS_ROUTER) request = { ...request, model: undefined };
  if (request.model !== undefined) {
    if (!getCatalogModel(request.model)) {
      return { ok: false, status: 400, error: `Unknown model "${request.model.slice(0, 100)}"` };
    }
    const refusal = (await ctx.runQuery(internal.microApps.platform.modelRefusal, {
      organizationId: request.organizationId,
      model: request.model,
    })) as string | null;
    if (refusal) return { ok: false, status: 400, error: refusal };
  }

  const maxTokens = Math.min(request.maxTokens ?? DEFAULT_AI_TOKENS, MAX_AI_TOKENS);
  const reserved = worstCaseMicros(request.model, request.messages, maxTokens);
  const day = utcDay();
  const room = (await ctx.runMutation(internal.microApps.usage.reserveAi, {
    appId: request.appId,
    space,
    micros: reserved,
  })) as boolean;
  if (!room) return { ok: false, status: 402, error: "This app has used its AI allowance for today" };

  const settle = (actual: number) =>
    ctx.runMutation(internal.microApps.usage.settleAi, { appId: request.appId, space, reserved, actual, day });

  let result: AiCompleteResult<unknown>;
  try {
    result = await call(ctx, {
      siteKey: APPS_AI_SITE,
      organizationId: request.organizationId,
      userId: request.userId,
      messages: request.messages,
      ...(request.model !== undefined ? { modelOverride: request.model } : {}),
      maxTokens,
      title: `${PRODUCT_NAME} ${APPS_AI_SITE}`,
    });
  } catch (error) {
    // The message names the site and model, never what was sent.
    // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
    console.error(`[microApps] ai.complete failed for app ${request.appId}`);
    await settle(0);
    if (isRateLimited(error)) return { ok: false, status: 429, error: "Rate limited; try again shortly" };
    return { ok: false, status: 502, error: "The model call failed" };
  }

  await settle(costMicrosOf(result));
  return { ok: true, text: result.content };
}

const aiMessage = v.object({
  role: v.union(v.literal("system"), v.literal("user"), v.literal("assistant")),
  content: v.string(),
});
const spaceArg = v.optional(v.union(v.literal("live"), v.literal("preview")));

export const completeAi = internalAction({
  args: {
    appId: v.id("microApps"),
    space: spaceArg,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    messages: v.array(aiMessage),
    model: v.optional(v.string()),
    maxTokens: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ ok: true; text: string } | Refusal> => {
    return await completeForApp(ctx, args);
  },
});
