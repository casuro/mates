// Why a builder's turn did not come about, as one short line for its owner with the one thing to do about it. What Claude Code and
// Codex say of it themselves (agents/*.cjs) names a command, a web address or a status code.

const NAMES = { claude: { program: "Claude Code", plan: "Claude" }, codex: { program: "Codex", plan: "ChatGPT" } };
const AGAIN = "then send your message again.";
const SETTINGS = "under Settings, Plans";

/** When the plan is free again, in the tool's own words or as the time it gave; "" when it did not say. */
function free(said) {
  const at = /\|\s*(\d{10})\b/.exec(said)?.[1];
  if (at) {
    const when = new Date(at * 1000), far = when - Date.now() > 12 * 3600_000;
    return when.toLocaleString(undefined, { hour: "numeric", minute: "2-digit", ...(far ? { month: "short", day: "numeric" } : {}) });
  }
  const words = /\b(?:resets?|try again)\s+(?:(?:at|on|after)\s+)?((?:in\s+)?[A-Z0-9][^.()|\n]{0,40})/i.exec(said)?.[1]?.trim() ?? "";
  return /\d/.test(words) ? words.replace(/[\s·,]+$/, "") : "";
}

/** The same for a model of Casuro (cloud-agent.cjs). What the server says of a model it will not run is already for the person. */
function ofCasuro(said) {
  const is = (what) => what.test(said), waits = true;
  const why = /^Out of credits: (.+?)\.?(?: Credits are managed.*)?$/i.exec(said)?.[1];
  if (why && !/credits/i.test(why)) return { waits, words: `${why}.` }; // the server's own reason, such as an account on hold
  if (is(/^Out of credits/i)) return { waits, words: `You are out of credits. Add some under Settings, Billing, ${AGAIN}` };
  if (is(/sign in to (?:casuro|mates)|\b401\b/i)) return { waits, words: `You are not signed in to Mates. Sign in ${SETTINGS}, ${AGAIN}` };
  if (is(/no connection|unable to connect|stream disconnected/i)) return { waits, words: `Mates could not be reached. Check your connection, ${AGAIN}` };
  if (is(/overloaded|\b(?:429|50\d)\b/i)) return { waits, words: "Mates is busy. Send your message again in a minute." };
  if (is(/not enabled for|not available to|does not support|is below the/i)) return { waits, words: "This model cannot build apps here. Pick another one, then send your message again." };
  return { waits: false, words: "The builder could not finish. Send your message again." };
}

/** { words, waits }. `waits`: the next message would meet the same, so what is waiting is not begun. */
function trouble(agent, error) {
  if (agent === "cloud") return ofCasuro(String(error ?? "").replace(/\s+/g, " ").trim());
  const { program, plan } = NAMES[agent] ?? NAMES.claude, said = String(error ?? "").replace(/\s+/g, " ").trim(), is = (what) => what.test(said);
  if (is(/ is not installed\b/i)) return { waits: true, words: `${program} is not installed. Get it ${SETTINGS}, ${AGAIN}` };
  if (is(/would have used an API key|signed in with a key/i)) return { waits: true, words: `${program} is signed in with a key, not a ${plan} plan. Sign in with the plan ${SETTINGS}, ${AGAIN}` };
  if (is(/\bnot (?:logged|signed) in\b|\/login\b|\b(?:log|sign) ?in again\b|\b(?:session|sign-in|login|token)\b.{0,40}\b(?:expired|revoked|invalid|refreshed)\b|\b401\b|unauthori[sz]ed|failed to authenticate/i)) return { waits: true, words: `${program} is not signed in. Sign in ${SETTINGS}, ${AGAIN}` };
  if (is(/\b(?:hit|reached)\b.{0,40}\blimit\b|\blimit reached\b|usage limit/i)) {
    const when = free(said);
    return { waits: true, words: `Your ${plan} plan has reached its limit. Send your message again ${!when ? "later" : /^in\b/i.test(when) ? when : `after ${when}`}.` };
  }
  if (is(/\b(?:429|503|529)\b|overloaded|at capacity|rate limit/i)) return { waits: true, words: `${plan} is busy. Send your message again in a minute.` };
  if (is(/\b(?:unable|failed|could not) to (?:connect|reach)|ENOTFOUND|ECONN|ETIMEDOUT|network error|fetch failed|stream disconnected|connection (?:error|refused|reset|closed)/i)) return { waits: true, words: `${plan} could not be reached. Check your connection, ${AGAIN}` };
  if (is(/^Stopped: /)) return { waits: true, words: said }; // agents/*.cjs: it was about to do what it may not
  return { waits: false, words: /send your message again\.?$/i.test(said) ? said : `${program} could not finish. Send your message again.` };
}

module.exports = { trouble };
