// Small facts about an agent's work that every chat states the same way:
// a one-line glimpse of some text, why a turn failed, how long it has run.
// Pure, and shared with the iPhone app (README.md in this folder).

/** Trim any text down to a single glanceable line. */
export function glimpse(text: string, max = 84): string {
  const line = text
    .replace(/[`*_#>]/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  if (!line) return "";
  return line.length > max ? line.slice(0, max).trimEnd() + "…" : line;
}

/** The human part of a settlement error ("direct(sub_…) failed: Connection error." -> "Connection error."). */
export function settlementReason(error: unknown): string {
  const message =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message)
        : "";
  return message
    .replace(/^direct\([^)]*\) failed: /, "")
    .trim()
    .replace(/\.$/, "");
}

/** mm:ss for the run timer. */
export function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
