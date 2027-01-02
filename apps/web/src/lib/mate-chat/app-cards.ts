import { PRODUCT_NAME } from "./product";

// Which app a mate's tool call was about, so the chat
// can draw the app itself where the mate worked on it, and how that app is
// doing in a few words. The id is read from the tool's answer, never from
// what the model wrote.

const APP_TOOLS = new Set(["build_app", "change_app", "app_details", "manage_app"]);

/** A tool's answer as an object, parsed when it is text, or null. */
export function record(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return record(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The app's id in the answer of one of the app tools, or null. */
export function appOfToolCall(toolName: string, result: unknown): string | null {
  if (!APP_TOOLS.has(toolName)) return null;
  const outer = record(result);
  const answer = outer && "output" in outer ? record(outer.output) : outer;
  const id = answer?.appId ?? answer?.id;
  return typeof id === "string" && id ? id : null;
}

interface Part {
  type: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
}

/**
 * Where each app's card goes: under the last message that dealt with the
 * app, so a conversation about one app carries one card, near its end.
 * Message index to the apps drawn there.
 */
export function appCardPlaces(messages: readonly { role: string; content: string | readonly Part[] }[]): Map<number, string[]> {
  const last = new Map<string, number>();
  messages.forEach((message, i) => {
    if (message.role !== "assistant" || typeof message.content === "string") return;
    for (const part of message.content) {
      const app = part.type === "tool-call" && part.toolName ? appOfToolCall(part.toolName, part.result) : null;
      if (app) last.set(app, i);
    }
  });
  const places = new Map<number, string[]>();
  for (const [app, i] of last) places.set(i, [...(places.get(i) ?? []), app]);
  return places;
}

interface Said {
  role: string;
  content: string | readonly Part[];
  metadata?: { custom?: Record<string, unknown> };
}

/**
 * The last message in which the mate prepared a copy of itself to share, or
 * -1. A refusal prepared none. On a Mac it says so with its next words, and
 * the card goes under the last of that reply.
 */
export function preparedCopyAt(messages: readonly Said[]): number {
  const at = messages.findLastIndex(({ role, content, metadata }) =>
    role === "assistant" && (metadata?.custom?.share === true || (typeof content !== "string" && content.some((part) => {
      if (part.type !== "tool-call" || part.toolName !== "share_copy_write") return false;
      const outer = record(part.result);
      return (outer && "output" in outer ? record(outer.output) : outer)?.prepared === true;
    }))),
  );
  if (at < 0 || messages[at].metadata?.custom?.share !== true) return at;
  const { mac } = messages[at].metadata.custom;
  let last = at;
  while (messages[last + 1]?.role === "assistant" && messages[last + 1].metadata?.custom?.mac === mac) last++;
  return last;
}

/** Whether the mate was asked to connect GitHub in this message: the button to press is then on the card. */
export function askedForGitHub(content: string | readonly Part[]): boolean {
  if (typeof content === "string") return false;
  return content.some(
    (part) => part.type === "tool-call" && part.toolName === "manage_app" && record(part.args)?.action === "connect_github",
  );
}

/** What a card's status is read from: part of microApps.forMates.card. */
export interface AppStanding {
  status: string;
  visibility: string;
  builder: string;
  built: boolean;
  unpublishedChanges: boolean;
  lastPublish: { version: number; status: string } | null;
  publicCheck: { state: string } | null;
  takenDown: string | null;
  setupError: string | null;
}

const PUBLISHING = new Set(["building", "migrating", "starting"]);

/** How a standing is marked: still moving, out there, gone wrong, or none of these. */
export type Tone = "busy" | "good" | "bad" | "quiet";

/** What is so for the app, in a few words, and how that is marked. */
export function appCardStatus(app: AppStanding): { words: string; tone: Tone } {
  if (app.takenDown) return { words: `Taken down by ${PRODUCT_NAME}`, tone: "bad" };
  if (app.builder === "being set up") return app.setupError ? { words: "Could not be set up", tone: "bad" } : { words: "Setting up", tone: "busy" };
  if (app.builder !== "idle") return { words: app.built ? "Being changed" : "Being built", tone: "busy" };
  if (app.lastPublish && PUBLISHING.has(app.lastPublish.status)) return { words: `Publishing version ${app.lastPublish.version}`, tone: "busy" };
  if (app.publicCheck?.state === "checking") return { words: "Being checked before it goes public", tone: "busy" };
  if (app.status === "paused") return { words: "Paused", tone: "quiet" };
  if (app.status === "live") {
    const who = app.visibility === "public" ? "Public" : "Published";
    return { words: app.unpublishedChanges ? `${who}, with changes not published yet` : who, tone: "good" };
  }
  if (app.built) return { words: "Ready to try, not published", tone: "quiet" };
  return app.setupError ? { words: "Could not be set up", tone: "bad" } : { words: "Not built yet", tone: "quiet" };
}
