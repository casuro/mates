import { onMateTurnSettled } from "../../missions/award";
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "../../_generated/server";
import { isMeteredSite, meterCost } from "../../billing/credits";
import type { Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { getCatalogModel } from "./catalog";
import { recordAutoSavings } from "./autoSavings";
import { billedCost } from "./billedCost";
import { usageTokens, type OpenRouterUsageTokens } from "./usageTokens";

export type ProviderUsage = OpenRouterUsageTokens & {
  total_tokens?: number;
  /** USD, as the provider stated it. OpenRouter returns this per call. */
  cost?: number;
  /** The call ran on one of our own provider keys; `cost` is then only OpenRouter's fee. */
  is_byok?: boolean;
  /** What the provider billed us directly on a BYOK call (lib/ai/billedCost.ts). */
  cost_details?: { upstream_inference_cost?: number | null } | null;
};

/** USD to integer micro-USD. Ledgers sum integers; floats drift. */
export function toMicros(usd: number): number {
  return Math.round(usd * 1_000_000);
}

export type CostStatus =
  | "pending"
  | "provider_reported"
  | "estimated"
  | "unavailable"
  | "unknown";

type CostEventStatus = "attempted" | "completed" | "failed";

export type CostEventIdentity = {
  idempotencyKey: string;
  occurredAt: number;
  ownerType: "platform" | "organization" | "user";
  organizationId?: Id<"organizations">;
  userId?: Id<"users">;
  siteKey: string;
  costCategory: string;
  recordedBy: string;
  provider: string;
  model: string;
  /** "tokens" for an LLM call; "seconds", "requests" elsewhere. */
  unit: string;
  subjectType?: string;
  subjectId?: string;
  correlationId?: string;
  /** Casuro Auto picked this call's model, or this is its question (lib/ai/autoSavings.ts). */
  routed?: boolean;
};

export type CostEventSettlement = {
  idempotencyKey: string;
  status: "completed" | "failed";
  settledAt: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  quantity?: number;
  costMicros?: number;
  model?: string;
  costStatus: CostStatus;
  providerRequestId?: string;
  meta?: Record<string, string | number | boolean>;
  error?: string;
};

const metaValidator = v.record(
  v.string(),
  v.union(v.string(), v.number(), v.boolean()),
);

const costStatusValidator = v.union(
  v.literal("pending"),
  v.literal("provider_reported"),
  v.literal("estimated"),
  v.literal("unavailable"),
  v.literal("unknown"),
);

const costEventIdentityArgs = {
  idempotencyKey: v.string(),
  occurredAt: v.number(),
  ownerType: v.union(v.literal("platform"), v.literal("organization"), v.literal("user")),
  organizationId: v.optional(v.id("organizations")),
  userId: v.optional(v.id("users")),
  siteKey: v.string(),
  costCategory: v.string(),
  recordedBy: v.string(),
  provider: v.string(),
  model: v.string(),
  unit: v.string(),
  subjectType: v.optional(v.string()),
  subjectId: v.optional(v.string()),
  correlationId: v.optional(v.string()),
  routed: v.optional(v.boolean()),
};

export function costEventKey(callId: string) {
  return callId;
}

export function buildSettlement({ model, usage }: { model?: string; usage?: ProviderUsage | null }) {
  // OpenRouter's fee plus, on our own provider key, the provider's bill.
  const stated = billedCost(usage);
  const catalogModel = model ? getCatalogModel(model) : undefined;
  const pricedUsd =
    catalogModel && usage &&
    (usage.prompt_tokens !== undefined || usage.completion_tokens !== undefined)
      ? ((usage.prompt_tokens ?? 0) * catalogModel.costPer1MInput +
         (usage.completion_tokens ?? 0) * catalogModel.costPer1MOutput) / 1_000_000
      : undefined;

  const quantity =
    usage?.total_tokens ??
    (usage && (usage.prompt_tokens !== undefined || usage.completion_tokens !== undefined)
      ? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0)
      : undefined);

  return {
    // The whole prompt and the whole completion, and how much of each was
    // cache or reasoning (./usageTokens.ts).
    ...usageTokens(usage),
    quantity,
    // A cost the provider stated is not the same as one we computed from
    // a rate card, and a bill should carry the difference.
    ...(stated !== undefined
      ? { costMicros: toMicros(stated), costStatus: "provider_reported" as CostStatus }
      : pricedUsd === undefined
        ? { costStatus: "unavailable" as CostStatus }
        : { costMicros: toMicros(pricedUsd), costStatus: "estimated" as CostStatus }),
  };
}

export function buildFailure({ error }: { error: string }) {
  return { error, costStatus: "unknown" as CostStatus };
}

export function shouldSettle(current: CostEventStatus, next: CostEventStatus, error?: string) {
  return (current === "attempted" && (next === "completed" || next === "failed")) ||
    (current === "failed" && error === "Ledger settlement timed out" && next === "completed");
}

export async function startCostEvent(
  ctx: Pick<MutationCtx, "db">,
  args: CostEventIdentity,
): Promise<Id<"aiCostEvents">> {
  const existing = await ctx.db
    .query("aiCostEvents")
    .withIndex("by_idempotency", (q) => q.eq("idempotencyKey", args.idempotencyKey))
    .first();
  if (existing) return existing._id;

  const id = await ctx.db.insert("aiCostEvents", {
    ...args,
    status: "attempted",
    costStatus: "pending",
  });
  return id;
}

export async function settleCostEvent(
  ctx: Pick<MutationCtx, "db" | "scheduler">,
  args: CostEventSettlement,
): Promise<Id<"aiCostEvents">> {
  const existing = await ctx.db
    .query("aiCostEvents")
    .withIndex("by_idempotency", (q) => q.eq("idempotencyKey", args.idempotencyKey))
    .first();
  if (!existing) throw new Error(`AI cost event ${args.idempotencyKey} was not started`);
  if (!shouldSettle(existing.status, args.status, existing.error)) return existing._id;

  const previousCostMicros = existing.costMicros ?? 0;
  await ctx.db.patch(existing._id, args);
  // The row is the record; the period counters are what wallets are
  // checked against (billing/credits.ts). Charged by the change, so a late
  // re-settlement or a correction moves them by the difference.
  const delta = (args.costMicros ?? 0) - previousCostMicros;
  if (existing.organizationId && isMeteredSite(existing.siteKey)) {
    await meterCost(ctx, existing.organizationId, delta, existing.userId);
    // A mate's turn that cost something is a mate that answered: the
    // person's first is a mission, and makes an invitation count.
    if (delta > 0) await onMateTurnSettled(ctx, existing);
  }
  // What Casuro Auto saved against the personal agents' models.
  await recordAutoSavings(ctx, { ...existing, ...args });
  return existing._id;
}

export const start = internalMutation({
  args: costEventIdentityArgs,
  handler: async (ctx, args) => await startCostEvent(ctx, args),
});

export const settle = internalMutation({
  args: {
    idempotencyKey: v.string(),
    status: v.union(v.literal("completed"), v.literal("failed")),
    settledAt: v.number(),
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    cacheReadTokens: v.optional(v.number()),
    cacheWriteTokens: v.optional(v.number()),
    reasoningTokens: v.optional(v.number()),
    quantity: v.optional(v.number()),
    costMicros: v.optional(v.number()),
    model: v.optional(v.string()),
    costStatus: costStatusValidator,
    providerRequestId: v.optional(v.string()),
    meta: v.optional(metaValidator),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => await settleCostEvent(ctx, args),
});

/** A call's row still `attempted` this long after it opened is stale. */
export const LEDGER_STALE_MS = 15 * 60 * 1000;
/** Rows read by one page of reconcileStale: about 1 KB each, far below a function's read limit. */
export const RECONCILE_PAGE_SIZE = 100;
/** Pages one run works through before leaving the rest to the next cron run. */
export const RECONCILE_MAX_PAGES = 50;
/** How far the summary line counts what a capped run left behind. */
const RECONCILE_REMAINING_COUNT = 1000;

type ReconcileResult = { reconciled: number; pages: number; continued: boolean; remaining?: number };

// The provider response normally settles within seconds. Preserve the attempt
// for audit, but stop an interrupted worker from looking indefinitely pending.
// A late successful settlement is explicitly allowed by shouldSettle above.
//
// The table is far too big for one function to scan, so a run reads only
// rows still `attempted`, through by_status_time, a page at a time; each page
// is its own transaction and schedules the next until the range is done or
// the run has used RECONCILE_MAX_PAGES. A row leaves the range when it is
// closed, so a crashed or overlapping run cannot close one twice.
export const reconcileStale = internalMutation({
  args: {
    // Set on the pages a run schedules; the cron starts a run with none.
    startedAt: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pages: v.optional(v.number()),
    reconciled: v.optional(v.number()),
  },
  // Typed by hand: the handler schedules itself, which TypeScript cannot infer through.
  handler: async (ctx, args): Promise<ReconcileResult> => {
    const startedAt = args.startedAt ?? Date.now();
    const staleBefore = startedAt - LEDGER_STALE_MS;
    const { page, isDone, continueCursor } = await ctx.db.query("aiCostEvents")
      .withIndex("by_status_time", (q) => q.eq("status", "attempted").lte("occurredAt", staleBefore))
      .paginate({ numItems: RECONCILE_PAGE_SIZE, cursor: args.cursor ?? null });

    const now = Date.now();
    let reconciled = args.reconciled ?? 0;
    for (const row of page) {
      await ctx.db.patch(row._id, {
        status: "failed",
        settledAt: now,
        costStatus: "unavailable",
        error: "Ledger settlement timed out",
      });
      reconciled++;
    }

    const pages = (args.pages ?? 0) + 1;
    if (!isDone && pages < RECONCILE_MAX_PAGES) {
      await ctx.scheduler.runAfter(0, internal.lib.ai.costLedger.reconcileStale, {
        startedAt,
        cursor: continueCursor,
        pages,
        reconciled,
      });
      return { reconciled, pages, continued: true };
    }

    // The run ends here: count what the next run still has to close.
    let remaining = 0;
    if (!isDone) {
      const left = await ctx.db.query("aiCostEvents")
        .withIndex("by_status_time", (q) => q.eq("status", "attempted").lte("occurredAt", staleBefore))
        .take(RECONCILE_REMAINING_COUNT);
      remaining = left.length;
    }
    const remainingText = remaining >= RECONCILE_REMAINING_COUNT ? `${remaining}+` : String(remaining);
    // eslint-disable-next-line no-console -- the run's one summary line, read in the Convex logs
    console.log(`reconcileStale: reconciled ${reconciled} rows in ${pages} pages, ${remainingText} remaining`);
    return { reconciled, pages, continued: false, remaining };
  },
});
