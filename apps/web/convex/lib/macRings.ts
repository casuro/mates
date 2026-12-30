import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/** The ask a Mac made that this call came from (mates/phoneFromMac.ts), or null: the Flue host names a room `...out-<ring>`. */
export async function macRingOf(ctx: Pick<QueryCtx, "db">, livekitRoom: string): Promise<Doc<"mateMacRings"> | null> {
  const ring = /^(?:openai-sip:|phone-)out-([0-9a-f-]{36})$/.exec(livekitRoom)?.[1];
  return ring ? await ctx.db.query("mateMacRings").withIndex("by_ring", (q) => q.eq("ring", ring)).first() : null;
}
