// How a model's facts read on the Models page: its short name, its prices
// and its two ratings. Pure, and shared with the iPhone app (README.md in
// this folder).

/** A model's name without the maker in front: "Anthropic: Claude" is "Claude". */
export function shortModelName(name: string): string {
  return name.includes(":") ? name.slice(name.indexOf(":") + 1).trim() : name;
}

/** Dollars per 1M tokens. */
export function modelPrice(perMillion: number): string {
  if (perMillion === 0) return "Free";
  if (perMillion < 1) return `$${perMillion.toFixed(2)}`;
  return `$${perMillion % 1 === 0 ? perMillion : perMillion.toFixed(2)}`;
}

export interface Rating {
  filled: number;
  label: string;
}

/** Output tokens a second, out of four. */
export function speedRating(tps: number | undefined): Rating | null {
  if (tps === undefined) return null;
  if (tps >= 200) return { filled: 4, label: "Fastest" };
  if (tps >= 100) return { filled: 3, label: "Fast" };
  if (tps >= 50) return { filled: 2, label: "Moderate" };
  return { filled: 1, label: "Slow" };
}

/** The intelligence index, out of five. */
export function reasoningRating(index: number | undefined): Rating | null {
  if (index === undefined) return null;
  if (index >= 47) return { filled: 5, label: "Highest" };
  if (index >= 40) return { filled: 4, label: "Higher" };
  if (index >= 30) return { filled: 3, label: "High" };
  if (index >= 15) return { filled: 2, label: "Moderate" };
  return { filled: 1, label: "Low" };
}
