import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { costSite } from "./costSites";
import { toMicros } from "./costLedger";

// One billable call that is not a registry model call.
//
// Transcription by the second, speech by the character, a voice session, a
// sandbox by the minute: real money, no model for an admin to choose, and
// often no price the provider hands back. The ledger already has the shape
// for that - `quantity` + `unit` carry the volume, and `costStatus:
// "unavailable"` says plainly that we know what was consumed but not yet
// what it cost. Recording the volume now is what makes pricing it later a
// rate-table change rather than an archaeology project.

export interface MeterCtx {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  runMutation: (reference: any, args: any) => Promise<any>;
}

export interface MeteredCall {
  /** A key from the registry or from EXTRA_COST_SITES. */
  siteKey: string;
  /** "openai", "deepgram", "daily", "e2b"... */
  provider: string;
  /** The provider's own name for what ran; "-" when there is nothing to name. */
  model: string;
  /** What `quantity` counts: "seconds", "characters", "requests", "sessions". */
  unit: string;
  organizationId?: Id<"organizations">;
  userId?: Id<"users">;
  subjectType?: string;
  subjectId?: string;
}

export interface MeteredResult<T> {
  value: T;
  /** How much of `unit` this call consumed. */
  quantity?: number;
  /** USD, when the provider states one or we can price it from a rate. */
  costUsd?: number;
  /** True only when the provider itself stated the figure. */
  costIsProviderReported?: boolean;
  providerRequestId?: string;
  meta?: Record<string, string | number | boolean>;
}

/**
 * Run `work`, recording one cost event whichever way it goes. The failure is
 * recorded too: a call that failed after the provider did the work is still
 * billable, and a call that failed before it is evidence either way.
 */
export async function meter<T>(
  ctx: MeterCtx,
  call: MeteredCall,
  work: () => Promise<MeteredResult<T>>,
): Promise<T> {
  const idempotencyKey = crypto.randomUUID();
  const site = costSite(call.siteKey);
  await ctx.runMutation(internal.lib.ai.costLedger.start, {
    idempotencyKey,
    occurredAt: Date.now(),
    ownerType: call.organizationId
      ? ("organization" as const)
      : call.userId
        ? ("user" as const)
        : ("platform" as const),
    ...(call.organizationId ? { organizationId: call.organizationId } : {}),
    ...(call.userId ? { userId: call.userId } : {}),
    siteKey: call.siteKey,
    costCategory: site.costCategory,
    recordedBy: "core",
    provider: call.provider,
    model: call.model,
    unit: call.unit,
    ...(call.subjectType ? { subjectType: call.subjectType } : {}),
    ...(call.subjectId ? { subjectId: call.subjectId } : {}),
    correlationId: idempotencyKey,
  });

  const settle = async (args: Record<string, unknown>) => {
    try {
      await ctx.runMutation(internal.lib.ai.costLedger.settle, {
        idempotencyKey,
        settledAt: Date.now(),
        ...args,
      });
    } catch (error) {
      // Never fail the work for the bookkeeping; the stale reconciler
      // closes anything left open.
      console.error(`[meter] could not settle ${call.siteKey}`, error);
    }
  };

  try {
    const result = await work();
    await settle({
      status: "completed",
      quantity: result.quantity,
      costMicros: result.costUsd === undefined ? undefined : toMicros(result.costUsd),
      costStatus:
        result.costUsd === undefined
          ? "unavailable"
          : result.costIsProviderReported
            ? "provider_reported"
            : "estimated",
      providerRequestId: result.providerRequestId,
      meta: result.meta,
    });
    return result.value;
  } catch (error) {
    await settle({
      status: "failed",
      costStatus: "unknown",
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
