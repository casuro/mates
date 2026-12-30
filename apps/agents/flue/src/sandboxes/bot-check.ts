// A page that says the browser may not go on: a "verify you are human"
// step or a block message. The page gets a line under its header saying
// so, for the model to notice; the page's own words decide.

export type BrowserOutcome = "ok" | "challenge" | "block" | "error";

export type BotVendor =
  | "cloudflare"
  | "aws"
  | "datadome"
  | "human"
  | "akamai"
  | "arkose"
  | "recaptcha"
  | "hcaptcha"
  | "other";

export interface ClassifyInput {
  status?: number;
  headers?: Record<string, string>;
  frameHosts?: string[];
  title?: string;
  text?: string;
}

export interface Classification {
  outcome: BrowserOutcome;
  vendor?: BotVendor;
  /** Whether a person could clear it on the page. */
  solvable: boolean;
}

const CHALLENGE = /captcha|verify (?:that )?you are (?:a )?human|just a moment/i;
const BLOCK = /access denied|you have been blocked/i;

export function classify({ status, title = "", text = "" }: ClassifyInput): Classification {
  const words = `${title}\n${text}`;
  if (CHALLENGE.test(words)) return { outcome: "challenge", solvable: true };
  if (BLOCK.test(words) || status === 403 || status === 429) return { outcome: "block", solvable: false };
  return { outcome: "ok", solvable: false };
}

/** Only the top of the page is read, so an article that mentions these words is not flagged. */
const LINES_READ = 30;

export const BOT_CHECK_HINT = "note: page looks like a bot check";
export const BLOCKED_HINT = "note: page looks blocked";

/** A snapshot, with a line under its header when the page looks like a bot check or a block. */
export function withBotCheckHint(snapshot: string, verdict?: Classification): string {
  const [head = "", ...rest] = snapshot.split("\n");
  const { outcome } = verdict ?? classify({ title: head, text: rest.slice(0, LINES_READ).join("\n") });
  if (outcome === "challenge") return [head, BOT_CHECK_HINT, ...rest].join("\n");
  if (outcome === "block") return [head, BLOCKED_HINT, ...rest].join("\n");
  return snapshot;
}
