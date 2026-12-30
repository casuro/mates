// What credits are spent on, each kind in one casuro colour, the same everywhere (the web's src/lib/credit-kinds.ts).
const PAINT: Record<string, [token: string, tint?: number]> = {
  Mates: ["green"], Evaluations: ["blue"], Episodes: ["cyan"], Insights: ["yellow"], Candidates: ["orange"], Content: ["dark"],
  Research: ["blue", 45], Calls: ["orange", 45],
};
export function kindColor(kind: string): string {
  const [token, tint] = PAINT[kind] ?? ["dark", 22], base = `var(--color-casuro-${token})`;
  return tint ? `color-mix(in srgb, ${base} ${tint}%, white)` : base;
}
