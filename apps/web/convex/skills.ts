import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireActiveMember } from "./lib/auth";
import {
  BUILTIN_BY_ID,
  BUILTIN_SKILLS,
  MAX_ORG_SKILLS,
  SKILL_TARGETS,
  builtinRef,
  cleanSkillDraft,
  customRef,
  parseSkillRef,
  type SkillDefinition,
  type SkillRef,
  type SkillTarget,
} from "./lib/skills";

// An organization's skills library: Casuro's built-ins
// plus its own, each provisioned to the agents it serves and enabled or
// not. Owners and admins write the library; every member reads it. Every
// mate in the organization loads the enabled mate skills.

type Ctx = QueryCtx | MutationCtx;

export interface LibrarySkill {
  ref: SkillRef;
  /** Casuro's or the organization's. */
  kind: "builtin" | "custom";
  /** What agents know it by: the built-in's id or the skill's slug. */
  name: string;
  title: string;
  description: string;
  instructions: string;
  targets: SkillTarget[];
  enabled: boolean;
  updatedAt: number | null;
}

const asTargets = (targets: string[]): SkillTarget[] =>
  SKILL_TARGETS.filter((t) => targets.includes(t));

/** The organization's library rows: not archived. */
async function orgSkillRows(ctx: Ctx, organizationId: Id<"organizations">) {
  const rows = await ctx.db
    .query("skills")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
  return rows.filter((r) => !r.archivedAt);
}

const rowSkill = (r: Doc<"skills">): LibrarySkill => ({
  ref: customRef(r._id),
  kind: "custom",
  name: r.slug,
  title: r.title,
  description: r.description,
  instructions: r.instructions,
  targets: asTargets(r.targets),
  enabled: r.enabled,
  updatedAt: r.updatedAt,
});

/** Built-ins first, in Casuro's order, then the organization's by name. */
async function libraryFor(
  ctx: Ctx,
  organizationId: Id<"organizations"> | undefined
): Promise<LibrarySkill[]> {
  const org = organizationId ? await ctx.db.get(organizationId) : null;
  const off = new Set(org?.skillsOff ?? []);
  const builtins: LibrarySkill[] = BUILTIN_SKILLS.map((s) => ({
    ref: builtinRef(s.id),
    kind: "builtin",
    name: s.id,
    title: s.title,
    description: s.description,
    instructions: s.instructions,
    targets: s.targets,
    enabled: !off.has(s.id),
    updatedAt: null,
  }));
  if (!organizationId) return builtins;
  const own = (await orgSkillRows(ctx, organizationId))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map(rowSkill);
  return [...builtins, ...own];
}

/** Enabled and provisioned to `target`. */
const available = (library: LibrarySkill[], target: SkillTarget) =>
  library.filter((s) => s.enabled && s.targets.includes(target));

const definition = (s: LibrarySkill): SkillDefinition => ({
  name: s.name,
  description: s.description,
  instructions: s.instructions,
});

/** What every mate in an organization mounts (mates/index.ts seedFor). */
export async function mateSkillDefinitions(
  ctx: Ctx,
  organizationId: Id<"organizations">
): Promise<SkillDefinition[]> {
  return available(await libraryFor(ctx, organizationId), "mate").map(definition);
}

async function isOrgAdmin(ctx: Ctx, organizationId: Id<"organizations">): Promise<boolean> {
  try {
    const { membership } = await requireActiveMember(ctx, organizationId);
    return membership.role === "owner" || membership.role === "admin";
  } catch {
    return false;
  }
}

async function requireSkillAdmin(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const { user, membership } = await requireActiveMember(ctx, organizationId);
  if (membership.role !== "owner" && membership.role !== "admin") {
    throw new ConvexError("Only owners and admins can change the skills library");
  }
  return user;
}

/** A name no other skill in the library already has. */
async function requireFreeSlug(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  slug: string,
  opts: { except?: Id<"skills"> } = {}
) {
  const taken = (
    await ctx.db
      .query("skills")
      .withIndex("by_org_slug", (q) => q.eq("organizationId", organizationId).eq("slug", slug))
      .collect()
  ).find((r) => !r.archivedAt && r._id !== opts.except);
  if (taken) throw new ConvexError(`There is already a skill called ${taken.title}`);
}

/** A skill the caller may change: the library's, for its owners and admins. */
async function writableSkill(ctx: MutationCtx, skillId: Id<"skills">) {
  const skill = await ctx.db.get(skillId);
  if (!skill || skill.archivedAt) throw new ConvexError("Skill not found");
  const user = await requireSkillAdmin(ctx, skill.organizationId);
  return { skill, user };
}

// ---------------------------------------------------------------------------
// The library

export const library = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireActiveMember(ctx, organizationId);
    return {
      canEdit: await isOrgAdmin(ctx, organizationId),
      skills: await libraryFor(ctx, organizationId),
    };
  },
});

const draftArgs = {
  title: v.string(),
  description: v.string(),
  instructions: v.string(),
  targets: v.array(v.string()),
};

export const createSkill = mutation({
  args: { organizationId: v.id("organizations"), ...draftArgs },
  handler: async (ctx, { organizationId, ...draft }) => {
    const user = await requireSkillAdmin(ctx, organizationId);
    const clean = cleanSkillDraft({ ...draft, targets: asTargets(draft.targets) });
    if ((await orgSkillRows(ctx, organizationId)).length >= MAX_ORG_SKILLS) {
      throw new ConvexError(`An organization can have at most ${MAX_ORG_SKILLS} skills`);
    }
    await requireFreeSlug(ctx, organizationId, clean.slug);
    const id = await ctx.db.insert("skills", {
      organizationId,
      ...clean,
      enabled: true,
      createdBy: user._id,
      updatedAt: Date.now(),
    });
    return customRef(id);
  },
});

export const updateSkill = mutation({
  args: { skillId: v.id("skills"), ...draftArgs },
  handler: async (ctx, { skillId, ...draft }) => {
    const { skill, user } = await writableSkill(ctx, skillId);
    const clean = cleanSkillDraft({ ...draft, targets: asTargets(draft.targets) });
    await requireFreeSlug(ctx, skill.organizationId, clean.slug, { except: skillId });
    await ctx.db.patch(skillId, { ...clean, updatedBy: user._id, updatedAt: Date.now() });
  },
});

export const archiveSkill = mutation({
  args: { skillId: v.id("skills") },
  handler: async (ctx, { skillId }) => {
    const { user } = await writableSkill(ctx, skillId);
    await ctx.db.patch(skillId, { archivedAt: Date.now(), updatedBy: user._id });
  },
});

/** On: the agents it is provisioned to load it. Off: none do. */
export const setSkillEnabled = mutation({
  args: { organizationId: v.id("organizations"), ref: v.string(), enabled: v.boolean() },
  handler: async (ctx, { organizationId, ref, enabled }) => {
    const user = await requireSkillAdmin(ctx, organizationId);
    const parsed = parseSkillRef(ref);
    if (parsed?.kind === "builtin" && BUILTIN_BY_ID.has(parsed.id)) {
      const org = await ctx.db.get(organizationId);
      const off = new Set(org?.skillsOff ?? []);
      if (enabled) off.delete(parsed.id);
      else off.add(parsed.id);
      await ctx.db.patch(organizationId, { skillsOff: [...off] });
      return;
    }
    const skillId = parsed?.kind === "custom" ? ctx.db.normalizeId("skills", parsed.id) : null;
    const skill = skillId ? await ctx.db.get(skillId) : null;
    if (
      !skillId ||
      !skill ||
      skill.archivedAt ||
      skill.organizationId !== organizationId
    ) {
      throw new ConvexError("Skill not found");
    }
    await ctx.db.patch(skillId, { enabled, updatedBy: user._id, updatedAt: Date.now() });
  },
});
