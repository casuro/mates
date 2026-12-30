import type { ThreadRow } from "@/lib/thread-rows";

// The thread without what a voice call handed to the mate. The rows are
// drawn first and the owner's words taken out after, so a time that headed
// them goes on to head the reply. Pure; tests/voice-call.test.mjs checks it.

/** `rows` without the owner's messages in `spoken` (lib/mate-chat spokenTurns). */
export function withoutSpoken(rows: ThreadRow[], spoken: ReadonlySet<string>): ThreadRow[] {
  if (!spoken.size) return rows;
  const out: ThreadRow[] = [];
  let cut = false;
  for (const row of rows) {
    if (row.kind === "user" && spoken.has(row.id)) {
      cut = true;
      continue;
    }
    const last = out[out.length - 1];
    if (row.kind === "time" && last?.kind === "time") {
      // Nothing came of what the time before it headed.
      out[out.length - 1] = row;
    } else if (cut && row.kind === "work" && last?.kind === "work") {
      // Words that joined work under way split it in two; without them it is one.
      out[out.length - 1] = { ...last, steps: [...last.steps, ...row.steps], running: last.running || row.running };
    } else {
      out.push(row);
    }
    cut = false;
  }
  return out;
}
