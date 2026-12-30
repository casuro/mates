import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { PRODUCT_NAME } from "../lib/product";

// One builder turn per app at a time, wherever it runs: on someone's Mac
// (localWork.ts) or in Casuro's cloud (builder.ts, claimTurn). The holder
// renews its claim while it works; one that stops renewing (a Mac that was
// closed, a host that restarted) loses it by itself. The claim only keeps
// two builders from working against each other. What keeps work from being
// lost is that a save names its parent (builder.ts, saveVersion).

export const CLAIM_MS = 3 * 60_000;

export type TurnHolder = { by: "cloud" } | { by: "mac"; device: string; name?: string };
type Claim = NonNullable<Doc<"microAppSessions">["turnClaim"]>;

/** The claim on this app that still counts, or null. */
export function liveClaim(session: Doc<"microAppSessions">, now = Date.now()): Claim | null {
  return session.turnClaim && session.turnClaim.until > now ? session.turnClaim : null;
}

const holds = (claim: Claim, holder: TurnHolder) =>
  claim.by === holder.by && (holder.by === "cloud" || claim.device === holder.device);

/** Who else is working on the app, as people read it, or null when `holder` may. */
export function busyWith(session: Doc<"microAppSessions">, holder: TurnHolder): { by: string; until: number } | null {
  const claim = liveClaim(session);
  return !claim || holds(claim, holder) ? null : { by: claimName(claim), until: claim.until };
}

export function claimName(claim: Claim): string {
  return claim.by === "cloud" ? PRODUCT_NAME : (claim.name ?? "Another Mac");
}

/** Takes or renews the claim; who has it when that is someone else. */
export async function takeClaim(
  ctx: MutationCtx,
  session: Doc<"microAppSessions">,
  holder: TurnHolder,
): Promise<{ ok: true; until: number } | { ok: false; by: string; until: number }> {
  const busy = busyWith(session, holder);
  if (busy) return { ok: false, ...busy };
  const until = Date.now() + CLAIM_MS;
  const name = holder.by === "mac" ? (holder.name ?? (session.turnClaim && holds(session.turnClaim, holder) ? session.turnClaim.name : undefined)) : undefined;
  await ctx.db.patch(session._id, {
    turnClaim: { by: holder.by, until, ...(holder.by === "mac" ? { device: holder.device } : {}), ...(name ? { name } : {}) },
  });
  return { ok: true, until };
}

/** Gives the claim up; nothing when someone else has it by now. */
export async function dropClaim(ctx: MutationCtx, session: Doc<"microAppSessions">, holder: TurnHolder): Promise<void> {
  if (session.turnClaim && holds(session.turnClaim, holder)) await ctx.db.patch(session._id, { turnClaim: undefined });
}
