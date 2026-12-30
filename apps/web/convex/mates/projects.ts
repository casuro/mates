import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { BOARD_LIMITS, type Project } from "../../src/lib/project-board";
import { requireActiveMember } from "../lib/auth";
import { whoReader } from "./boardWork";
import { activeMember } from "./index";

// Projects: each has a board of its own
// (mates/board.ts). One is the team's or one person's; the organization's
// default one takes the cards that name none.

type Ctx = QueryCtx | MutationCtx;
export type ProjectDoc = Doc<"mateProjects">;

/** Projects one person sees at once, and an organization or a person may have open. */
export const PROJECTS_MAX = 100;
/** Cards waiting for one person that are counted. */
const WAITING_READ_MAX = 200;

const colorValue = v.union(v.literal("blue"), v.literal("green"), v.literal("orange"), v.literal("yellow"), v.literal("cyan"), v.literal("dark"));
const NO_CARDS = { todo: 0, in_progress: 0, in_review: 0, done: 0 };

/** Whether this active member sees a project: the one rule for it and everything on it. */
export const seesProject = (project: ProjectDoc, userId: Id<"users">): boolean => project.privateTo === undefined || project.privateTo === userId;

function nameOf(text: string): string {
  const name = text.trim();
  if (!name || name.length > BOARD_LIMITS.PROJECT_NAME_MAX) throw new ConvexError(`Give it a name of up to ${BOARD_LIMITS.PROJECT_NAME_MAX} characters.`);
  return name;
}

/** The open projects of the team, or of one person. */
async function openProjects(ctx: Ctx, organizationId: Id<"organizations">, privateTo: Id<"users"> | undefined): Promise<ProjectDoc[]> {
  return await ctx.db
    .query("mateProjects")
    .withIndex("by_org_private", (q) => q.eq("organizationId", organizationId).eq("privateTo", privateTo).eq("archivedAt", undefined))
    .order("desc")
    .take(PROJECTS_MAX);
}

/** The projects a person sees: the default one, then by newest activity, and an Inbox of theirs last. The caller checks that they are an active member. */
export async function projectsSeenBy(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<ProjectDoc[]> {
  const all = [...(await openProjects(ctx, organizationId, undefined)), ...(await openProjects(ctx, organizationId, userId))];
  // Asked for by itself: it is there however quiet it has been.
  const first = await defaultOf(ctx, organizationId);
  const inbox = all.filter((p) => p.inboxOf !== undefined);
  const rest = all.filter((p) => p.inboxOf === undefined && !p.isDefault).sort((a, b) => b.activityAt - a.activityAt);
  return [...(first ? [first] : []), ...rest.slice(0, PROJECTS_MAX - inbox.length - (first ? 1 : 0)), ...inbox];
}

/** The default project, or null before anyone needed it. */
export const defaultOf = async (ctx: Ctx, organizationId: Id<"organizations">): Promise<ProjectDoc | null> =>
  await ctx.db
    .query("mateProjects")
    .withIndex("by_org_default", (q) => q.eq("organizationId", organizationId).eq("isDefault", true))
    .first();

/**
 * The organization's default project, made on first need by `userId`, an
 * active member. Nothing else sets `isDefault`: of two calls at once, both
 * read this index first, so Convex runs the later one again and it finds
 * the row.
 */
export async function defaultProjectFor(ctx: MutationCtx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<ProjectDoc> {
  const there = await defaultOf(ctx, organizationId);
  if (there) return there;
  const now = Date.now();
  const id = await ctx.db.insert("mateProjects", {
    organizationId,
    name: "Default",
    color: "blue",
    isDefault: true,
    createdBy: userId,
    counts: NO_CARDS,
    createdAt: now,
    activityAt: now,
  });
  return (await ctx.db.get(id))!;
}

/** The one project of this name among those a person sees, ignoring case; of several, the default one if it is among them. Null when there is none, or no telling which. */
export async function projectNamed(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">, name: string): Promise<ProjectDoc | null> {
  const wanted = name.trim().toLowerCase();
  const named = (await projectsSeenBy(ctx, organizationId, userId)).filter((p) => p.name.toLowerCase() === wanted);
  return named.length === 1 ? named[0] : (named.find((p) => p.isDefault) ?? null);
}

/** A project the signed-in person sees; one they may not see is not found. */
export async function requireProject(ctx: Ctx, projectId: Id<"mateProjects">) {
  const project = await ctx.db.get(projectId);
  if (!project) throw new ConvexError("This project is gone.");
  const { user, membership } = await requireActiveMember(ctx, project.organizationId);
  if (!seesProject(project, user._id)) throw new ConvexError("This project is gone.");
  return { project, user, membership };
}

export const list = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<{ projects: Project[] }> => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return { projects: [] };
    const projects = await projectsSeenBy(ctx, organizationId, user._id);
    const waiting = await ctx.db
      .query("mateBoardCards")
      .withIndex("by_org_waiting", (q) => q.eq("organizationId", organizationId).eq("waitingUserId", user._id))
      .take(WAITING_READ_MAX);
    const who = whoReader(ctx);
    return {
      projects: await Promise.all(
        projects.map(async (p) => ({
          _id: p._id,
          name: p.name,
          color: p.color,
          visibility: p.privateTo === undefined ? ("team" as const) : ("me" as const),
          createdBy: await who({ kind: "user", id: p.createdBy }),
          createdAt: p.createdAt,
          isDefault: p.isDefault === true,
          ...(p.inboxOf !== undefined ? { inbox: true } : {}),
          counts: p.counts,
          needsYou: waiting.filter((card) => card.projectId === p._id).length,
        })),
      ),
    };
  },
});

export const create = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    color: v.optional(colorValue),
    visibility: v.optional(v.union(v.literal("team"), v.literal("me"))),
  },
  handler: async (ctx, { organizationId, name, color, visibility }): Promise<Id<"mateProjects">> => {
    const { user } = await requireActiveMember(ctx, organizationId);
    const privateTo = visibility === "me" ? user._id : undefined;
    if ((await openProjects(ctx, organizationId, privateTo)).length >= PROJECTS_MAX) throw new ConvexError(`There can be ${PROJECTS_MAX} projects at once. Archive one first.`);
    const now = Date.now();
    return await ctx.db.insert("mateProjects", {
      organizationId,
      name: nameOf(name),
      color: color ?? "blue",
      ...(privateTo ? { privateTo } : {}),
      createdBy: user._id,
      counts: NO_CARDS,
      createdAt: now,
      activityAt: now,
    });
  },
});

export const rename = mutation({
  args: { projectId: v.id("mateProjects"), name: v.string(), color: v.optional(colorValue) },
  handler: async (ctx, { projectId, name, color }): Promise<void> => {
    const { project } = await requireProject(ctx, projectId);
    if (project.inboxOf !== undefined) throw new ConvexError("The Inbox keeps its name.");
    await ctx.db.patch(projectId, { name: nameOf(name), ...(color ? { color } : {}) });
  },
});

export const archive = mutation({
  args: { projectId: v.id("mateProjects"), archived: v.boolean() },
  handler: async (ctx, { projectId, archived }): Promise<void> => {
    const { project } = await requireProject(ctx, projectId);
    if (project.inboxOf !== undefined) throw new ConvexError("The Inbox cannot be archived.");
    if (project.isDefault) throw new ConvexError("The default project cannot be removed.");
    if (archived !== (project.archivedAt !== undefined)) await ctx.db.patch(projectId, { archivedAt: archived ? Date.now() : undefined });
  },
});
