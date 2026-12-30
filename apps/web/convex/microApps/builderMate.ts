import { ConvexError } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { shapeOf } from "../lib/agentLooks";
import { avatarOf } from "../lib/mateAvatar";

// The mate an app's builder works as. Picked on the Apps page when the app
// is made, kept on its builder session (microAppSessions.mateId). The
// builder stays the builder: its sandbox, its tools and its rules. What the
// mate gives it is who it is: a name and a face in the chat, the model and
// thinking level its owner set, and its instructions, which the builder
// follows where they do not go against its own.
//
// A mate is private to its owner, so only the person making the app may
// pick one, and only one of their own in the same account. A mate deleted
// since is no mate: the builder is Casuro's again.

const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high"]);
export type BuilderThinking = "off" | "minimal" | "low" | "medium" | "high";

/** The mate a new app's maker picked, checked to be theirs. */
export async function pickedMate(
  ctx: Pick<QueryCtx, "db">,
  mateId: Id<"mates">,
  organizationId: Id<"organizations">,
  userId: Id<"users">,
): Promise<Doc<"mates">> {
  const mate = await ctx.db.get(mateId);
  if (!mate || mate.ownerId !== userId || mate.organizationId !== organizationId) {
    throw new ConvexError("That mate is not one of yours in this workspace");
  }
  return mate;
}

/** The mate this session's builder works as, or null. */
export async function builderMate(
  ctx: Pick<QueryCtx, "db">,
  session: Pick<Doc<"microAppSessions">, "mateId" | "organizationId">,
): Promise<Doc<"mates"> | null> {
  if (!session.mateId) return null;
  const mate = await ctx.db.get(session.mateId);
  return mate && mate.organizationId === session.organizationId ? mate : null;
}

/** A mate's thinking level, when it is one the builder has. */
export function mateThinking(mate: Doc<"mates"> | null): BuilderThinking | undefined {
  const level = mate?.thinkingLevel;
  return level && THINKING_LEVELS.has(level) ? (level as BuilderThinking) : undefined;
}

/** What the chat draws the builder with: nothing of the mate's own words. */
export async function mateFace(ctx: Pick<QueryCtx, "db" | "storage">, mate: Doc<"mates"> | null) {
  if (!mate) return null;
  return {
    name: mate.name,
    color: mate.color ?? null,
    texture: mate.texture ?? null,
    shape: shapeOf(mate),
    avatar: await avatarOf(ctx, mate),
    voice: mate.voice,
  };
}
