import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import type { Who } from "../../src/lib/project-board";
import { whoReader, type CardDoc } from "./boardWork";
import { seesProject } from "./projects";

// A card one person gave to another.

const GIVEN_MAX = 20;

export type GivenCard = { _id: Id<"mateBoardCards">; projectId: Id<"mateProjects">; title: string; by: Who; at: number };

/** `by` gave it to `assignee`, themselves or through a mate of theirs; one taken for oneself, or given to no person, is nobody's news. */
export async function noteGiven(ctx: MutationCtx, card: CardDoc, by: Id<"users">, assignee: CardDoc["assignee"]): Promise<void> {
  const to = assignee?.kind === "user" ? ctx.db.normalizeId("users", assignee.id) : null;
  if (to && to !== by) await ctx.db.patch(card._id, { givenTo: to, givenBy: by, givenAt: Date.now() });
  else if (card.givenTo !== undefined) await ctx.db.patch(card._id, { givenTo: undefined, givenBy: undefined, givenAt: undefined });
}

/** The caller checks that this person is an active member. */
export async function givenTo(ctx: QueryCtx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<GivenCard[]> {
  const cards = await ctx.db
    .query("mateBoardCards")
    .withIndex("by_org_given", (q) => q.eq("organizationId", organizationId).eq("givenTo", userId))
    .order("desc")
    .take(GIVEN_MAX);
  const who = whoReader(ctx);
  const read = await Promise.all(
    cards.map(async (card): Promise<GivenCard | null> => {
      const project = await ctx.db.get(card.projectId);
      if (!project || project.archivedAt !== undefined || !seesProject(project, userId) || !card.givenBy || !card.givenAt) return null;
      return { _id: card._id, projectId: card.projectId, title: card.title, by: await who({ kind: "user", id: card.givenBy }), at: card.givenAt };
    }),
  );
  return read.filter((card) => card !== null);
}
