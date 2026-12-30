/* How a recorded step reads in the lanes: pure, so tests can check it. */

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
export const firstLine = (text: string) => text.split(/\n/).find((line) => line.trim())?.trim() ?? "";

/* A tool call's label from its arguments: the search, the page, else its first text argument. */
export function stepLabel(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (typeof a.query === "string") return clip(a.query, 120);
  if (typeof a.url === "string") {
    try { const u = new URL(a.url); return clip(`${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`, 120); } catch { return clip(a.url, 120); }
  }
  const text = Object.values(a).find((value) => typeof value === "string" && value.trim());
  return typeof text === "string" ? clip(firstLine(text), 120) : name.replace(/_/g, " ");
}

