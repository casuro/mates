import type { Doc } from "../../_generated/dataModel";

// Which of a maker's models are current, by rule from the registry that is
// read from OpenRouter every day (ai/models.ts), so a new one is found and
// the one it replaces goes without anyone typing a name. Read by the public
// list (ai/publicModels.ts) and Wingmate's (mates/mac.ts), each of which
// first drops the models that do not suit it.

/** Served only to organizations their maker has verified. */
const CLOSED = /mythos|cyber/;
/** A family its maker has not renewed for this long before its newest model is over. */
const OVER_MS = 183 * 24 * 60 * 60_000;

/** "anthropic/claude-opus-5.6" is of "anthropic/claude-opus": the name without its versions, sizes and dates. */
export const familyOf = (id: string): string => {
  const [maker, name = ""] = id.split("/");
  return `${maker}/${name.split("-").map((word) => word.replace(/\d.*$/, "")).filter((word) => word.length > 1).join("-")}`;
};

type Listed = Pick<Doc<"aiModels">, "modelId" | "provider" | "releasedAt">;

/**
 * The newest model of each family, by maker and newest first. Variants
 * ("...:batch") are left out, and so is a name of three words, which is a
 * special edition of another ("gpt-sol-pro", "gpt-chat-latest").
 */
export function newestOfFamilies<T extends Listed>(rows: T[]): T[] {
  const newest = new Map<string, T>(), last = new Map<string, number>();
  const at = (row?: T) => row?.releasedAt ?? 0;
  for (const row of rows) {
    const family = familyOf(row.modelId);
    if (row.modelId.includes(":") || CLOSED.test(family) || family.split("/")[1].split("-").length > 2) continue;
    if (at(row) > at(newest.get(family))) newest.set(family, row);
    last.set(row.provider, Math.max(at(row), last.get(row.provider) ?? 0));
  }
  return [...newest.values()]
    .filter((row) => at(row) > (last.get(row.provider) ?? 0) - OVER_MS)
    .sort((a, b) => a.provider.localeCompare(b.provider) || at(b) - at(a));
}
