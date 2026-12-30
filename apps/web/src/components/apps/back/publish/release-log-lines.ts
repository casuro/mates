// A version's kept log as lines the page can draw (release-log.tsx): what
// each says, when it was printed, and whether it is a step's name or the
// line that says why a release failed.

export interface LogLine {
  /** When it was printed, in milliseconds; null for a line kept without a time. */
  at: number | null;
  text: string;
  /** A step's name ("> install"), the job's own headings. */
  step: boolean;
  /** The line that says why a release failed. */
  failed: boolean;
}

/** The kept text as lines: each is "<milliseconds>\t<line>" (apps/agents/flue app-release.ts releaseLog). */
export function logLines(text: string): LogLine[] {
  const out: LogLine[] = [];
  for (const raw of text.replace(/\n$/, "").split("\n")) {
    const stamped = /^(\d{10,16})\t(.*)$/.exec(raw);
    const line = stamped ? stamped[2] : raw;
    const step = line.startsWith("> ");
    // The blank line the job prints before a step's name is spacing for a
    // plain text file, not a line of the log.
    if (line === "" && out.length > 0 && !out[out.length - 1].step) {
      out.push({ at: stamped ? Number(stamped[1]) : null, text: "", step: false, failed: false });
      continue;
    }
    if (line === "") continue;
    out.push({ at: stamped ? Number(stamped[1]) : null, text: step ? line.slice(2) : line, step, failed: line.startsWith("Failed:") });
  }
  // A blank row right before a step's name only pushes it down: drop it.
  return out.filter((line, i) => !(line.text === "" && out[i + 1]?.step));
}

const two = (n: number) => String(n).padStart(2, "0");
/** A line's time as a log shows it, in the reader's own zone: 2026-11-21 13:39:44. */
export function logTime(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
