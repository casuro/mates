/**
 * The single entry point for LLM calls in the backend.
 *
 * Every call site names a registry site key instead of a model id. This file
 * resolves the key to a model, makes the request, and reports back the model
 * that actually ran so callers can record honest metadata.
 *
 * Implemented with plain fetch rather than the OpenAI SDK so it behaves
 * identically in the Convex V8 runtime and in `"use node"` actions; both host
 * call sites today.
 */

import type { Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { getGroup, getSite, groupKeyOf } from "./registry";
import { buildFailure, buildSettlement, costEventKey } from "./costLedger";
import { getCatalogModel, isRouter, type CatalogModel } from "./catalog";
import { DECIDER, decideModel } from "./decide";
import { MODEL_CALLER } from "../instance";
import type { RoutingCandidate } from "./routing";
import { hostPreferences, retryOnDefaultHosts } from "./hosts";
import { parseModelJson } from "./json";
import { resolveSite, type OverrideRow } from "./resolution";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

/**
 * Content is `string` for ordinary text, or an array of content blocks for
 * multimodal calls (image understanding passes `image_url` blocks).
 */
export type AiMessageContent = string | Array<Record<string, unknown>>;

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: AiMessageContent;
}

const EPHEMERAL = { type: "ephemeral" } as const;

/**
 * A text block that ends the part of a prompt shared by many calls: the
 * provider may cache the prompt up to here.
 * Put it at the end of what is the same from call to
 * call, and what varies after it, in the same message or a later one.
 * Anthropic models cache only where a request marks it; every other
 * vendor caches a repeated prefix by itself, so for them the mark is
 * taken off and the message sent exactly as plain text (`forModel`).
 */
export function cacheBreakpoint(text: string): Record<string, unknown> {
  return { type: "text", text, cache_control: EPHEMERAL };
}

/** Whether OpenRouter needs this model's cache marked (Anthropic) or caches on its own. */
export function marksCache(model: string): boolean {
  return model.startsWith("anthropic/");
}

/** A message's text, whether it is a string or text blocks. */
export function textOf(content: AiMessageContent): string {
  if (typeof content === "string") return content;
  return content.every((part) => part.type === "text" && typeof part.text === "string")
    ? content.map((part) => part.text as string).join("")
    : JSON.stringify(content);
}

/**
 * The messages as this model is sent them: cache marks kept for a model
 * that needs them; for any other, taken off, and a message that was only
 * text blocks sent as the one string it was split from, so a vendor that
 * caches by itself sees the same bytes as before the mark was added.
 */
export function forModel(model: string, messages: AiMessage[]): AiMessage[] {
  return marksCache(model) ? messages : plainMessages(messages);
}

/** The messages with every cache mark taken off, a message of text blocks joined back into its string. */
export function plainMessages(messages: AiMessage[]): AiMessage[] {
  return messages.map((message) => {
    if (typeof message.content === "string" || !message.content.some((part) => "cache_control" in part)) return message;
    const parts = message.content.map((part) =>
      Object.fromEntries(Object.entries(part).filter(([key]) => key !== "cache_control")),
    );
    return {
      ...message,
      content: parts.every((part) => part.type === "text" && typeof part.text === "string")
        ? parts.map((part) => part.text as string).join("")
        : parts,
    };
  });
}

/**
 * Minimal context shape; every LLM call happens inside an action. Typed loosely
 * so both action and node-action contexts satisfy it without importing the
 * generated ActionCtx into every call site.
 */
export interface AiResolveCtx {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  runQuery: (reference: any, args: any) => Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  runMutation: (reference: any, args: any) => Promise<any>;
}

export interface AiCompleteArgs {
  /** Registry site key, e.g. "apps.ai". */
  siteKey: string;
  messages: AiMessage[];
  /** Organization whose overrides apply. */
  organizationId?: Id<"organizations">;
  /** The person the call is for, so the bill names them. */
  userId?: Id<"users">;
  temperature?: number;
  maxTokens?: number;
  /** Ask for JSON and parse the result tolerantly into `parsed`. */
  json?: boolean;
  /** OpenAI-style tool definitions, passed through untouched. */
  tools?: unknown[];
  toolChoice?: unknown;
  /**
   * Explicit model, bypassing resolution. Only for call sites that already
   * accept a caller-supplied model; must still exist in the catalog.
   */
  modelOverride?: string;
  /** Shown in the OpenRouter dashboard to make spend attributable. */
  title?: string;
  /** Abort the request after this long; the call then fails like any other. */
  timeoutMs?: number;
}

/**
 * Passed through verbatim from the API. Deliberately snake_case: callers write
 * this straight into `aiRuns.meta.usage`, so renaming the fields would change
 * the shape of already-stored records.
 */
export interface AiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  /** OpenRouter's reported spend in USD, when available. */
  cost?: number;
  /** How much of the prompt was read from or written to the provider's cache (lib/ai/usageTokens.ts). */
  prompt_tokens_details?: { cached_tokens?: number | null; cache_write_tokens?: number | null } | null;
  /** How much of the completion was reasoning. */
  completion_tokens_details?: { reasoning_tokens?: number | null } | null;
}

export interface AiCompleteResult<T> {
  /** Raw assistant text. Empty string for a pure tool call. */
  content: string;
  /** Populated when `json` was set. */
  parsed: T | null;
  /** Tool calls, when the model made any. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  toolCalls: any[] | null;
  /** The model that actually ran. Record this, never a hardcoded string. */
  model: string;
  usage: AiUsage | null;
}

function ledgerOwner(args: AiCompleteArgs) {
  if (args.organizationId) {
    return {
      ownerType: "organization" as const,
      organizationId: args.organizationId,
      ...(args.userId ? { userId: args.userId } : {}),
    };
  }
  return { ownerType: "platform" as const, organizationId: undefined };
}

/**
 * Resolve a site key to a model id: site override, then group override, then
 * the registry default.
 *
 * Without an organizationId there is nothing to look up, so the default
 * applies. A failed lookup also falls back to the default rather than throwing:
 * an unreachable settings read must not take down the call.
 */
export interface AiOrgContext {
  organizationId?: Id<"organizations">;
}

export async function resolveModel(
  ctx: AiResolveCtx,
  siteKey: string,
  context: AiOrgContext = {}
): Promise<string> {
  return (await resolveModelFor(ctx, siteKey, context)).model;
}

/** resolveModel, plus the organization the answer came from (undefined = the default applied). */
export async function resolveModelFor(
  ctx: AiResolveCtx,
  siteKey: string,
  context: AiOrgContext = {}
): Promise<{ model: string; organizationId?: Id<"organizations"> }> {
  const site = getSite(siteKey);
  if (!site) {
    throw new Error(`Unknown AI site key: ${siteKey}`);
  }
  if (site.perOrg === false) return { model: site.defaultModel };

  let overrides: OverrideRow[] = [];
  let extras = new Map<string, CatalogModel>();
  const orgId = context.organizationId;
  try {
    if (!orgId) return { model: site.defaultModel };

    overrides = await ctx.runQuery(
      internal.lib.ai.settings.getOverridesForOrg,
      { organizationId: orgId }
    );
    // Models this organization enabled beyond the catalog. Read here as
    // well as in the settings UI, so what an admin was offered is what
    // actually runs.
    extras = new Map(
      (
        (await ctx.runQuery(internal.lib.ai.settings.getExtraModelsForOrg, {
          organizationId: orgId,
        })) as CatalogModel[]
      ).map((m) => [m.id, m])
    );
  } catch (error) {
    console.error(
      `[ai] could not read model overrides for ${siteKey}; using default`,
      error
    );
    return { model: site.defaultModel };
  }

  const resolved = resolveSite(siteKey, overrides, extras);
  if (resolved.ignoredOverride) {
    console.warn(
      `[ai] ignoring override ${resolved.ignoredOverride.key}=${resolved.ignoredOverride.model} for ${siteKey}: ${resolved.ignoredOverride.reason}`
    );
  }
  return { model: resolved.model, organizationId: orgId };
}

/**
 * A site set to Casuro Auto: pick the model for this one call from what
 * the organization allows and the site accepts, the way a mate picks one
 * per turn (lib/ai/decide.ts). The question itself is billed to the site
 * it decided for, as a request rather than tokens. Never throws: a router
 * that cannot decide runs the site's default.
 */
export async function routeCall(
  ctx: AiResolveCtx,
  args: Pick<AiCompleteArgs, "siteKey" | "messages">,
  organizationId: Id<"organizations"> | undefined,
  owner: ReturnType<typeof ledgerOwner>,
): Promise<string> {
  const site = getSite(args.siteKey)!;
  if (!organizationId) return site.defaultModel;
  try {
    const seed = (await ctx.runQuery(internal.lib.ai.settings.getRoutingForSite, {
      organizationId,
      siteKey: args.siteKey,
    })) as { candidates: RoutingCandidate[] };
    if (seed.candidates.length === 0) return site.defaultModel;
    // The last user turn is the task; the system prompt says the site's
    // job in general and would make every call look alike.
    const task =
      [...args.messages].reverse().find((m) => m.role === "user")?.content ??
      args.messages.map((m) => textOf(m.content)).join("\n");
    const decision = await decideModel({
      task: textOf(task),
      candidates: seed.candidates,
    });
    console.log(
      `[router] ${args.siteKey} -> ${decision.model} (${decision.reason}` +
        (decision.confidence === undefined ? "" : ` ${decision.confidence.toFixed(2)}`) +
        `, ${decision.ms}ms)`
    );
    if (decision.queried) {
      const idempotencyKey = costEventKey(`route:${crypto.randomUUID()}`);
      const group = getGroup(groupKeyOf(args.siteKey));
      await ctx.runMutation(internal.lib.ai.costLedger.start, {
        idempotencyKey,
        occurredAt: Date.now(),
        ...owner,
        siteKey: args.siteKey,
        costCategory: group?.costCategory ?? "Other",
        recordedBy: "core",
        unit: "requests",
        provider: "openrouter",
        model: DECIDER,
        correlationId: idempotencyKey,
        routed: true,
      });
      await ctx.runMutation(internal.lib.ai.costLedger.settle, {
        idempotencyKey,
        settledAt: Date.now(),
        status: "completed",
        quantity: 1,
        costMicros: decision.cost === undefined ? undefined : Math.round(decision.cost * 1_000_000),
        costStatus: decision.cost === undefined ? "unavailable" : "provider_reported",
      });
    }
    return decision.model;
  } catch (error) {
    console.error(`[router] ${args.siteKey} could not route; using the default`, error);
    return site.defaultModel;
  }
}

/** The chat completions body for one call to `model`. */
export function chatBody(
  model: string,
  args: Pick<AiCompleteArgs, "messages" | "temperature" | "maxTokens" | "json" | "tools" | "toolChoice">,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: forModel(model, args.messages),
  };
  if (args.temperature !== undefined) body.temperature = args.temperature;
  if (args.maxTokens !== undefined) body.max_tokens = args.maxTokens;
  if (args.json) body.response_format = { type: "json_object" };
  if (args.tools) body.tools = args.tools;
  if (args.toolChoice) body.tool_choice = args.toolChoice;
  // A model that reasons unless told not to (catalog `reasoning: "off"`).
  if (getCatalogModel(model)?.reasoning === "off") body.reasoning = { enabled: false };
  // Ask OpenRouter to return real spend so callers can record cost.
  body.usage = { include: true };
  return body;
}

/**
 * Call the resolved model for a registry site.
 *
 * Throws on transport or API failure; callers that must not fail the
 * surrounding workflow should catch, as several already do.
 */
export async function aiComplete<T = unknown>(
  ctx: AiResolveCtx,
  args: AiCompleteArgs
): Promise<AiCompleteResult<T>> {
  const site = getSite(args.siteKey);
  if (!site) {
    throw new Error(`Unknown AI site key: ${args.siteKey}`);
  }

  let model: string;
  let resolvedOrg: Id<"organizations"> | undefined = args.organizationId;
  if (args.modelOverride) {
    if (!getCatalogModel(args.modelOverride)) {
      throw new Error(
        `Model "${args.modelOverride}" is not in the catalog (site ${args.siteKey})`
      );
    }
    model = args.modelOverride;
  } else {
    const resolved = await resolveModelFor(ctx, args.siteKey, {
      organizationId: args.organizationId,
    });
    model = resolved.model;
    resolvedOrg = resolved.organizationId ?? resolvedOrg;
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not configured");
  }

  const callId = crypto.randomUUID();
  const owner = ledgerOwner(args);
  // Casuro Auto names no model; this call picks one.
  const routed = isRouter(model);
  if (routed) model = await routeCall(ctx, args, resolvedOrg, owner);
  const group = getGroup(groupKeyOf(args.siteKey));
  const idempotencyKey = costEventKey(callId);
  await ctx.runMutation(internal.lib.ai.costLedger.start, {
    idempotencyKey,
    occurredAt: Date.now(),
    ...owner,
    siteKey: args.siteKey,
    costCategory: group?.costCategory ?? "Other",
    recordedBy: "core",
    unit: "tokens",
    provider: "openrouter",
    model,
    correlationId: callId,
    ...(routed ? { routed: true } : {}),
  });

  const settle = async (result: Record<string, unknown>) => {
    try {
      await ctx.runMutation(internal.lib.ai.costLedger.settle, {
        idempotencyKey,
        settledAt: Date.now(),
        ...result,
      });
    } catch (error) {
      console.error(`[ai] could not settle cost event ${callId}`, error);
    }
  };

  const body = chatBody(model, args);
  // Background work goes to the model's cheapest host at fp8 or better
  // (lib/ai/hosts.ts); everything else keeps OpenRouter's default routing.
  const provider = hostPreferences(site.hosts, model);
  if (provider) body.provider = provider;

  try {
    const signal = args.timeoutMs !== undefined ? AbortSignal.timeout(args.timeoutMs) : undefined;
    const send = () =>
      fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          ...(MODEL_CALLER && {
            "HTTP-Referer": MODEL_CALLER.url,
            "X-Title": args.title || `${MODEL_CALLER.name} ${args.siteKey}`,
          }),
        },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    let response = await send();
    if (retryOnDefaultHosts(response.status, provider !== undefined)) {
      // No host of this model meets the preferences (one served only
      // below fp8): it runs where it ran before cheapest routing.
      console.warn(`[ai] ${args.siteKey} (${model}): no host at fp8 or better; sent again on default routing`);
      delete body.provider;
      response = await send();
    }

    if (!response.ok) {
      let detail = "";
      try {
        detail = await response.text();
      } catch {
        // body unavailable; status alone has to do
      }
      const snippet = detail.length > 1000 ? `${detail.slice(0, 1000)}...` : detail;
      throw new Error(
        `OpenRouter error for ${args.siteKey} (${model}): ${response.status} ${response.statusText} ${snippet}`
      );
    }

    const data = await response.json();
    const usage: AiUsage | null = data?.usage ?? null;
    await settle({
      status: "completed",
      ...buildSettlement({ model, usage }),
      providerRequestId: typeof data?.id === "string" ? data.id : undefined,
    });

    const message = data?.choices?.[0]?.message;
    if (!message) {
      throw new Error(
        `OpenRouter returned no message for ${args.siteKey} (${model})`
      );
    }

    const content: string = message.content || "";
    const toolCalls = message.tool_calls ?? null;

    let parsed: T | null = null;
    if (args.json) {
      parsed = parseModelJson<T>(content || "{}");
    }

    return { content, parsed, toolCalls, model, usage };
  } catch (error) {
    await settle({
      status: "failed",
      ...buildFailure({ error: error instanceof Error ? error.message : String(error) }),
    });
    throw error;
  }
}
