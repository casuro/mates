import { ConvexError } from "convex/values";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { PLUGINS } from "./matePlugins";
import { PRODUCT_NAME } from "./product";

// Skills: know-how an agent loads when a task calls for it.
// Each is a name, a one-line description the agent sees
// in its catalog, and markdown instructions it reads only when it
// activates the skill, so a long library costs nothing until it is used.
//
// An organization keeps one library: Casuro's built-ins plus its own (the
// skills table). Each skill is provisioned to the agents it serves and
// enabled or not; every mate in the organization loads the enabled mate
// skills.
//
// A skill travels as a SKILL.md file (the Agent Skills format): YAML front
// matter with `name` and `description`, Casuro's own fields under
// `metadata`, and the instructions as the markdown body.
//
// Pure module: shared by the Convex functions, the glue queries the Flue
// agents read, and the UI.

export const MAX_SKILL_TITLE = 60;
// The agent's catalog line; the runtime allows 1024, but a short line is
// what makes the agent pick the right skill.
export const MAX_SKILL_DESCRIPTION = 300;
export const MAX_SKILL_INSTRUCTIONS = 20_000;
export const MAX_ORG_SKILLS = 100;

/** The agents a skill can be provisioned to. */
export const SKILL_TARGETS = ["mate"] as const;
export type SkillTarget = (typeof SKILL_TARGETS)[number];
export const SKILL_TARGET_LABELS: Record<SkillTarget, string> = {
  mate: "Mates",
};

export type SkillRef = `builtin:${string}` | `custom:${string}`;

export interface BuiltinSkill {
  id: string;
  title: string;
  description: string;
  instructions: string;
  targets: SkillTarget[];
}

/** What an agent mounts: the runtime's skill shape. */
export interface SkillDefinition {
  name: string;
  description: string;
  instructions: string;
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [];

export const BUILTIN_BY_ID = new Map(BUILTIN_SKILLS.map((s) => [s.id, s]));

// Names an organization's skill cannot take: Casuro's built-ins, and the
// mate plugins' skills, which a mate mounts under the plugin's id.
const RESERVED_NAMES = new Set<string>([
  ...BUILTIN_SKILLS.map((s) => s.id),
  ...PLUGINS.map((p) => p.id),
]);

export const builtinRef = (id: string): SkillRef => `builtin:${id}`;
export const customRef = (id: string): SkillRef => `custom:${id}`;

export function parseSkillRef(ref: string): { kind: "builtin" | "custom"; id: string } | null {
  const m = /^(builtin|custom):(.+)$/.exec(ref);
  return m ? { kind: m[1] as "builtin" | "custom", id: m[2] } : null;
}

/** The name an agent knows a skill by: lowercase words joined by hyphens. */
export function skillSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

/** "our-support-tone" -> "Our support tone": a title for a file with none. */
export function titleFromSlug(slug: string): string {
  const words = slug.replace(/-+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface SkillDraft {
  title: string;
  description: string;
  instructions: string;
  targets: SkillTarget[];
}

/** Trimmed and checked; throws the message a person should see. */
export function cleanSkillDraft(draft: SkillDraft): SkillDraft & { slug: string } {
  const title = draft.title.trim().replace(/\s+/g, " ");
  const description = draft.description.trim().replace(/\s+/g, " ");
  const instructions = draft.instructions.trim();
  const targets = SKILL_TARGETS.filter((t) => draft.targets.includes(t));
  if (!title) throw new ConvexError("Give the skill a name");
  if (title.length > MAX_SKILL_TITLE) {
    throw new ConvexError(`Skill names are limited to ${MAX_SKILL_TITLE} characters`);
  }
  const slug = skillSlug(title);
  if (!slug) throw new ConvexError("Give the skill a name with letters or numbers");
  if (RESERVED_NAMES.has(slug)) {
    throw new ConvexError(`"${title}" is the name of a ${PRODUCT_NAME} skill; choose another`);
  }
  if (!description) throw new ConvexError("Say when to use this skill");
  if (description.length > MAX_SKILL_DESCRIPTION) {
    throw new ConvexError(`The description is limited to ${MAX_SKILL_DESCRIPTION} characters`);
  }
  if (!instructions) throw new ConvexError("Write the skill's instructions");
  if (instructions.length > MAX_SKILL_INSTRUCTIONS) {
    throw new ConvexError(
      `Instructions are limited to ${MAX_SKILL_INSTRUCTIONS.toLocaleString("en-US")} characters`
    );
  }
  if (targets.length === 0) throw new ConvexError("Choose who the skill is for");
  return { title, description, instructions, targets, slug };
}

// ---------------------------------------------------------------------------
// SKILL.md

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export interface SkillFile {
  title: string;
  description: string;
  instructions: string;
  /** Absent when the file does not say; the caller keeps its own. */
  targets?: SkillTarget[];
}

/**
 * A SKILL.md read back: front matter to fields, body to instructions.
 * Takes Casuro's `metadata.title` and `metadata.agents` when present, else
 * a title from `name`. A file with no front matter is all instructions.
 * Throws a readable message when the front matter is not valid YAML.
 */
export function parseSkillFile(text: string): SkillFile {
  const match = FRONT_MATTER.exec(text.replace(/^\uFEFF/, ""));
  if (!match) return { title: "", description: "", instructions: text.trim() };
  let data: unknown;
  try {
    data = parseYaml(match[1]);
  } catch (e) {
    throw new Error(`The front matter is not valid YAML: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
  }
  const fm = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const meta = (fm.metadata && typeof fm.metadata === "object" ? fm.metadata : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const agents = str(meta.agents)
    .split(/[\s,]+/)
    .filter((t): t is SkillTarget => (SKILL_TARGETS as readonly string[]).includes(t));
  return {
    title: str(meta.title) || (str(fm.name) ? titleFromSlug(str(fm.name)) : ""),
    description: str(fm.description),
    instructions: text.slice(match[0].length).trim(),
    ...(agents.length ? { targets: agents } : {}),
  };
}

/** A skill as a SKILL.md: the file an agent would read, and what export writes. */
export function skillFile(skill: SkillDraft): string {
  const front = stringifyYaml(
    {
      name: skillSlug(skill.title) || "untitled-skill",
      description: skill.description.trim(),
      metadata: { title: skill.title.trim(), agents: skill.targets.join(" ") },
    },
    { lineWidth: 0 }
  ).trim();
  return `---\n${front}\n---\n\n${skill.instructions.trim()}\n`;
}
