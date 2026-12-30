// What the server needs to know to run on a host (Railway) rather than on a
// developer's machine. The host's PORT
// is what tells the two apart.

export interface Hosting {
  port: number;
  /** Calls at one time, in and out together. */
  calls: number;
  /** How long a stop waits for the calls in progress before it ends them. */
  graceMs: number;
}

type Env = Record<string, string | undefined>;

/** Set in every case. FLUE_ACCESS_TOKEN: Flue answers nobody without it. */
const NEEDED = ["OPENAI_API_KEY", "OPENAI_WEBHOOK_SECRET", "OPENAI_SIP_PROJECT_ID", "CONVEX_URL", "FLUE_AGENT_SECRET", "FLUE_SELF_URL", "FLUE_ACCESS_TOKEN", "RAILWAY_DEPLOYMENT_DRAINING_SECONDS"];
/** A carrier's calls in, and its calls out: each is set whole or not at all. */
const TOGETHER = [
  ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY"],
  ["TELNYX_OPENAI_SIP_USERNAME", "TELNYX_OPENAI_SIP_PASSWORD"],
  ["PLIVO_OPENAI_SIP_URL", "PLIVO_OPENAI_SIP_USERNAME", "PLIVO_OPENAI_SIP_PASSWORD"],
];
/**
 * A quarter of what was tried: the sound never comes through here, and 200
 * calls at once took 4% of a core and 71 MB. What it
 * bounds is spend, if somebody finds a way to ring us all day.
 */
const CALLS = 50;
/** Kept back from the drain: hanging up, OpenAI's last seconds, and the call's record in Convex. */
const CLOSING_S = 60;

/** The settings a hosted server lacks, by name only. */
export function missingSettings(env: Env): string[] {
  const set = (name: string) => Boolean(env[name]?.trim());
  const missing = NEEDED.filter((name) => !set(name));
  for (const group of TOGETHER) if (group.some(set)) missing.push(...group.filter((name) => !set(name)));
  if (!set("TELNYX_API_KEY") && !set("TELNYX_PUBLIC_KEY") && !set("PLIVO_AUTH_TOKEN") && !set("OPENAI_SIP_TEST_NUMBER")) missing.push("TELNYX_API_KEY with TELNYX_PUBLIC_KEY, or PLIVO_AUTH_TOKEN");
  return missing;
}

function whole(env: Env, name: string, least: number, otherwise?: number): number {
  const text = env[name]?.trim();
  if (!text && otherwise !== undefined) return otherwise;
  const value = /^\d+$/.test(text ?? "") ? Number(text) : NaN;
  if (!(value >= least)) throw new Error(`${name} must be a whole number, ${least} or more`);
  return value;
}

/** How to run on the host, or null on a developer's machine. Throws when a setting is missing: the host then keeps the version it has. */
export function hosting(env: Env): Hosting | null {
  if (!env.PORT?.trim()) return null;
  const missing = missingSettings(env);
  if (missing.length) throw new Error(`these settings are missing: ${missing.join(", ")}`);
  return {
    port: whole(env, "PORT", 1),
    calls: whole(env, "OPENAI_SIP_MAX_CALLS", 1, CALLS),
    graceMs: (whole(env, "RAILWAY_DEPLOYMENT_DRAINING_SECONDS", CLOSING_S + 1) - CLOSING_S) * 1000,
  };
}

/** Wait until nothing is in hand, or for so long. */
export async function settled(idle: () => boolean, ms = Infinity): Promise<void> {
  const until = Date.now() + ms;
  while (!idle() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
}
