import { ConvexError, v, type Infer } from "convex/values";

// How an agent or a mate looks: one of the animals below, saved by its id as
// the look's `shape`. A mate may wear an avatar of its own instead
// (./mateAvatar). What to draw is asked here, never read from a
// saved shape: rows from before there were only animals hold others.
// Plain data, no server imports: the browser bundles this file too.

// The colours a mate can have, which its name is written in where someone
// mentions it: the ids of COLOR_CHOICES in
// src/components/panel/agent-visuals.ts, which Convex cannot import.
// tests/mate-look.test.mjs fails if the two lists drift apart.
export const AGENT_COLORS = ["slate", "violet", "indigo", "sky", "emerald", "amber", "orange", "rose"] as const;

// The animals (src/components/mates/clip-mascot.tsx). The Mac app has the
// same four in the same order (apps/desktop/electron/cloud/index.cjs FACES).
export const MASCOT_CHARACTERS = [
  { id: "penguin", label: "Penguin" },
  { id: "koala", label: "Koala" },
  { id: "elephant", label: "Elephant" },
  { id: "red-panda", label: "Red panda" },
] as const;

export type MascotCharacterId = (typeof MASCOT_CHARACTERS)[number]["id"];

export const MASCOT_CHARACTER_IDS: readonly string[] = MASCOT_CHARACTERS.map((c) => c.id);

/** The animal a shape names; null when it names none. */
export function mascotCharacter(shape: string | null | undefined): MascotCharacterId | null {
  return shape && MASCOT_CHARACTER_IDS.includes(shape) ? (shape as MascotCharacterId) : null;
}

/** An animal for something that chose none: always the same one for the same key. The Mac app counts the same way. */
export function animalFor(key: string): MascotCharacterId {
  const sum = [...key].reduce((n, c) => n + c.charCodeAt(0), 0);
  return MASCOT_CHARACTERS[sum % MASCOT_CHARACTERS.length].id;
}

/** What a mate is drawn as: the animal it was given, and the one its id picks when it has none saved, or one of the OLD_SHAPES. */
export function shapeOf(mate: { _id: string; shape?: string | null }): string {
  return mascotCharacter(mate.shape) ?? animalFor(mate._id);
}

/** An animal for a new mate, so no two people's mates all look alike. */
export function randomMascotCharacter(): MascotCharacterId {
  return MASCOT_CHARACTERS[Math.floor(Math.random() * MASCOT_CHARACTERS.length)].id;
}

/**
 * How the app builder's helper number `order` (from 0) looks: an animal the
 * builder is not, on a colour. The two lists have no length in common, so
 * the first 24 helpers all differ.
 */
export function helperLook(order: number, builderShape: string): { shape: MascotCharacterId; color: string } {
  const others = MASCOT_CHARACTERS.filter((c) => c.id !== builderShape);
  return { shape: others[order % 3].id, color: AGENT_COLORS[(order + 1) % AGENT_COLORS.length] };
}

// What a mate could be before there were only animals, and what it could be
// made of. Rows and apps that still name one are taken as they are.
const OLD_SHAPES = /^(?:cercle|galet|squircle|capsule|triangle|hexagone|nuage|goutte|custom:(?:\d\.\d{2},){63}\d\.\d{2})$/;
const OLD_MATERIALS: readonly string[] = ["solid", "fur", "plush"];

/** One agent's own look; anything absent is the default. */
export const agentLook = v.object({
  color: v.optional(v.string()),
  texture: v.optional(v.string()),
  shape: v.optional(v.string()),
});

export type AgentLook = Infer<typeof agentLook>;

/**
 * Refuses a look nothing can draw, so a hand-made request cannot put
 * an arbitrary string where the client expects a known id. `who` names the
 * agent in the message.
 */
export function validateAgentLook(look: AgentLook, who?: string): void {
  const of = who ? ` for ${who}` : "";
  if (look.color && !(AGENT_COLORS as readonly string[]).includes(look.color)) {
    throw new ConvexError(`Unknown colour${of}: ${look.color}`);
  }
  if (look.texture && !OLD_MATERIALS.includes(look.texture)) {
    throw new ConvexError(`Unknown material${of}: ${look.texture}`);
  }
  if (look.shape && !mascotCharacter(look.shape) && !OLD_SHAPES.test(look.shape)) {
    throw new ConvexError(`Unknown shape${of}: ${look.shape}`);
  }
}
