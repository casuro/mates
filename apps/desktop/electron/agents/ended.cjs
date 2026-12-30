// What the chat says when an agent's program ended without a word about the turn. What it printed last is
// for the log: a person can do nothing with the tail of a crash.

// Sentences the programs write for a person, about something that person can act on. Whole lines only: a
// stack trace or a line of a log can hold the same words.
const KNOWN = /^(?:(?:you are |you're )?not (?:logged|signed) in\b|please (?:run|log|sign)\b.*\b(?:log|sign) ?in\b|your (?:session|sign-in|login|access token)\b.*\b(?:expired|revoked|refreshed)\b|you(?:'ve| have) (?:hit|reached)\b.*\blimit\b|(?:[\w-]+ ){0,4}limit reached\b|(?:unable|failed|could not) to connect\b|(?:no|check your) internet connection\b)[^{};]*$/i;

/** One sentence. `name` is what the person calls the agent, `stderr` the last it printed, `why` how it ended. */
function ended(name, stderr, why) {
  const lines = stderr.replace(/\x1b\[[\d;]*m/g, "").split("\n").map((l) => l.trim().replace(/^error: /i, ""));
  const known = lines.findLast((l) => l.length < 300 && KNOWN.test(l));
  if (known) return known;
  console.error(`[mates] ${name} stopped unexpectedly (${why})${stderr.trim() ? `:\n${stderr.trim()}` : ""}`);
  return `${name} stopped unexpectedly. Send your message again.`;
}

module.exports = { ended };
