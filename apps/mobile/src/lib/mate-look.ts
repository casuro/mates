// What a mate looks like, from its stored fields: which animal it is, and
// its colour, which tints its name. Pure (no React Native in it), so tests
// and the script that bakes the animals' pictures (scripts/bake-mascots.ts)
// read the same tables the app draws from.

/**
 * The animals a mate can be, in the server's order, which the rule below
 * counts in (apps/web/convex/lib/agentLooks.ts MASCOT_CHARACTERS). Keep the
 * two in step: tests/mobile-mate-look.test.mjs holds them together.
 */
export const MATE_CHARACTERS = [
  { id: "penguin", label: "Penguin" },
  { id: "koala", label: "Koala" },
  { id: "elephant", label: "Elephant" },
  { id: "red-panda", label: "Red panda" },
] as const;

export type MateCharacter = (typeof MATE_CHARACTERS)[number]["id"];

/** An animal for something that chose none: always the same one for the same key (agentLooks.ts animalFor). */
export function animalFor(key: string): MateCharacter {
  const sum = [...key].reduce((n, c) => n + c.charCodeAt(0), 0);
  return MATE_CHARACTERS[sum % MATE_CHARACTERS.length].id;
}

/**
 * What a mate is drawn as: the animal it was given, and the one its id picks
 * when it has none saved, or one of the round shapes mates once had
 * (agentLooks.ts shapeOf). `id` is the mate's own, or its principal in a
 * channel, which ends in it.
 */
export function mateCharacter(id: string, shape?: string | null): MateCharacter {
  return MATE_CHARACTERS.find((character) => character.id === shape)?.id ?? animalFor(id.slice(id.lastIndexOf(":") + 1));
}

/**
 * A mate's colours, as the web draws them: the ink of COLOR_CHOICES in
 * apps/web/src/components/panel/agent-visuals.ts, for the ids in
 * apps/web/convex/lib/agentLooks.ts AGENT_COLORS. Keep the two in step.
 */
const MATE_INKS = {
  slate: "#64748b",
  violet: "#8b5cf6",
  indigo: "#6366f1",
  sky: "#0ea5e9",
  emerald: "#10b981",
  amber: "#f59e0b",
  orange: "#f97316",
  rose: "#f43f5e",
} as const;

/** The ink of a mate's name; a mate with no colour wears emerald (mate-avatar.tsx DEFAULT_MATE_COLOR). */
export function mateInk(color?: string | null): string {
  return MATE_INKS[color && Object.hasOwn(MATE_INKS, color) ? (color as keyof typeof MATE_INKS) : "emerald"];
}
