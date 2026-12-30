// The abilities of a mate in a channel:
// what it can do for its owner through a source, one entry per ability,
// with the scope a level applies to, the sign-in it needs, the arguments
// the model may supply, what each level means in the owner's words, and
// how it is done: the plugin's own MCP tool and the fields each level
// keeps of its structured answer. Pure, with no server imports, so the
// gateway, the owner's settings and the tests read one table. The
// decision for a call is `decideReason`: the same answer `list_abilities`
// lists and `use_ability` acts on. Calendar is the one source with code
// of its own (lib/mateCalendar.ts): merging busy blocks and hiding
// private events are rules, not a choice of fields.

import { canonicalScope, scopeName, type Level, type Scope } from "./mateChannels";

/**
 * An ability's name: a refined one's own ("calendar.day", "email.find"),
 * or `<plugin>.<tool>` for any core tool of a plugin the owner connected,
 * built from the server's listing (dynamicAbility).
 */
export type AbilityId = string;

/** A level data comes back at: everything but `none` and `ask_owner`. */
export type DataLevel = "free_busy" | "summary" | "full";

export interface AbilityArg {
  name: string;
  /** What to pass, for the model: "a day as YYYY-MM-DD". */
  says: string;
  required: boolean;
}

export interface Ability {
  id: AbilityId;
  scope: Scope;
  /** `read` for a refined view of data; `tool` for a plugin's tool as it is, which may also act. */
  kind: "read" | "tool";
  /** The matePlugins id whose sign-in reaches the source. */
  plugin: string;
  /** The plugin as the owner knows it, for "has not connected ...". */
  pluginName: string;
  /** What it does, for the model and the owner: "look at one day of {owner}'s calendar". */
  says: string;
  args: readonly AbilityArg[];
  /** What each level lets through, as the owner would say it. A level missing here is one the scope cannot have. */
  levels: Partial<Record<DataLevel, string>>;
  /** The level the gateway asks the owner for when the policy says ask: what this ability is for. */
  asks: "summary" | "full";
  /** What the request says it would share, with the arguments' names filled in: "Event titles and times on {date}". */
  detail: string;
  /**
   * How it is done through the plugin's MCP server: the tool, its
   * arguments (a string naming one of `args` takes the model's value, any
   * other value is fixed), and the fields of the structured answer each
   * level keeps (keepPaths). A source without this has code of its own.
   */
  mcp?: {
    tool: string;
    input: Record<string, string | number | boolean>;
    keep: Partial<Record<DataLevel, readonly string[]>>;
  };
}

export const ABILITIES: readonly Ability[] = [
  {
    id: "calendar.day",
    scope: "google-calendar",
    kind: "read",
    plugin: "google-calendar",
    pluginName: "Google Calendar",
    says: "look at one day of {owner}'s calendar",
    args: [
      { name: "date", says: "the day as YYYY-MM-DD, in {owner}'s time zone", required: true },
      { name: "timezone", says: "an IANA zone to read the day in, when not {owner}'s own", required: false },
    ],
    levels: {
      free_busy: "can only find out when {owner} is busy that day",
      summary: "can see event names and times, no people or places",
      full: "can see names, times, people and places",
    },
    asks: "summary",
    detail: "Event titles and times on {date}",
  },
  {
    id: "email.find",
    scope: "gmail",
    kind: "read",
    plugin: "gmail",
    pluginName: "Gmail",
    says: "search {owner}'s email",
    args: [{ name: "query", says: "words to search for, as in Gmail's search box", required: true }],
    levels: {
      summary: "can see the subjects, sender names and dates of matching email",
      full: "can see subjects, senders with addresses, dates and a line of each matching email",
    },
    asks: "summary",
    detail: "Subjects, senders and dates of email matching \"{query}\"",
    mcp: {
      tool: "search_threads",
      input: { query: "query", pageSize: 10 },
      keep: {
        summary: ["threads[].id", "threads[].messageCount", "threads[].messages[].subject", "threads[].messages[].sender|name", "threads[].messages[].date"],
        full: ["threads[].id", "threads[].messageCount", "threads[].messages[].subject", "threads[].messages[].sender", "threads[].messages[].toRecipients", "threads[].messages[].date", "threads[].messages[].snippet"],
      },
    },
  },
  {
    id: "email.thread",
    scope: "gmail",
    kind: "read",
    plugin: "gmail",
    pluginName: "Gmail",
    says: "read one of {owner}'s email threads",
    args: [{ name: "thread", says: "the thread id, as email.find gave it", required: true }],
    levels: {
      summary: "can see the subjects, sender names and dates in the thread, not its text",
      full: "can read the thread's text",
    },
    asks: "full",
    detail: "One email thread of {owner}'s, with its text",
    mcp: {
      tool: "get_thread",
      input: { threadId: "thread" },
      keep: {
        summary: ["id", "messages[].subject", "messages[].sender|name", "messages[].date"],
        full: ["id", "messages[].subject", "messages[].sender", "messages[].toRecipients", "messages[].date", "messages[].plaintextBody"],
      },
    },
  },
];

/**
 * What a request opened by the gateway says it would share: the ability's
 * line with the owner and the arguments' values filled in. A value is the
 * asker's (a query, a date), never the owner's data, and is cut short.
 */
export function detailFor(ability: Ability, owner: string, args: Record<string, unknown>): string {
  return ability.detail.replace(/\{(\w+)\}/g, (_, key: string) => {
    if (key === "owner") return owner;
    const value = args[key];
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  });
}

export function abilityById(id: string): Ability | null {
  return ABILITIES.find((ability) => ability.id === id) ?? null;
}

/** The refined ability that stands in for a plugin's tool, when one does (gmail.search_threads is email.find). */
export function abilityByTool(plugin: string, tool: string): Ability | null {
  return ABILITIES.find((ability) => ability.plugin === plugin && ability.mcp?.tool === tool) ?? null;
}

/** A tool as a server lists it, as the listing cache keeps it (lib/mcpCall.ts McpListedTool). */
export type ListedTool = { name: string; description?: string; inputSchema?: string };

/** The first sentence of a description, for one line. */
function firstSentence(text: string | undefined, fallback: string): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return fallback;
  const end = clean.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? clean : clean.slice(0, end);
  return (sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence).replace(/^./, (c) => c.toLowerCase());
}

/**
 * A plugin's tool as an ability:
 * nothing hand-written. Its words are the server's, its
 * arguments its input schema's, and it has one view, everything: it runs
 * as it is and shares what it returns. At any middle level it is asked
 * about, since no one has said what a headline of it would be.
 */
export function dynamicAbility(plugin: string, tool: ListedTool): Ability {
  const name = scopeName(plugin);
  let properties: Record<string, { description?: string; type?: string }> = {};
  let required: string[] = [];
  try {
    const schema = tool.inputSchema ? (JSON.parse(tool.inputSchema) as { properties?: typeof properties; required?: string[] }) : {};
    properties = schema.properties ?? {};
    required = schema.required ?? [];
  } catch {
    properties = {};
  }
  const args: AbilityArg[] = Object.entries(properties).map(([key, prop]) => ({
    name: key,
    says: firstSentence(prop.description, prop.type ?? "a value"),
    required: required.includes(key),
  }));
  const stringArgs = args.filter((arg) => (properties[arg.name]?.type ?? "string") === "string").map((arg) => arg.name);
  return {
    id: `${plugin}.${tool.name}`,
    scope: plugin,
    kind: "tool",
    plugin,
    pluginName: name,
    says: firstSentence(tool.description, `run ${tool.name} in ${name}`),
    args,
    levels: { full: `can run ${tool.name} in ${name} and share what it returns` },
    asks: "full",
    detail: `Run ${tool.name} in ${name}${stringArgs.map((arg) => ` with ${arg} "{${arg}}"`).join("")}`,
    mcp: {
      tool: tool.name,
      input: Object.fromEntries(args.map((arg) => [arg.name, arg.name])),
      keep: { full: ["*"] },
    },
  };
}

/** The scope's data as the owner names it: "nothing from {owner}'s email", else the plugin's name. */
export function scopeNoun(scope: Scope): string {
  const nouns: Record<string, string> = { "google-calendar": "calendar", gmail: "email", "google-drive": "files" };
  return nouns[canonicalScope(scope)] ?? scopeName(scope);
}

/**
 * Why a call may or may not go ahead. `none` comes before `not_connected`:
 * a scope the owner shares nothing of is refused without looking for a
 * sign-in, and that refusal is recorded as a share at none (channelData.ts).
 */
export type Reason = "allowed" | "none" | "ask_owner" | "not_connected";

export interface Decision {
  ability: AbilityId;
  scope: Scope;
  /** The level in force for whoever asked: policy and any grant, as the channel is now. */
  level: Level;
  reason: Reason;
}

export function decideReason(level: Level, connected: boolean, ability?: Ability): Reason {
  if (level === "none") return "none";
  if (!connected) return "not_connected";
  if (level === "ask_owner") return "ask_owner";
  // A middle level the ability has no view for (a plugin's tool as it is): asked about, as at ask_owner.
  if (ability && !ability.levels[level as DataLevel]) return "ask_owner";
  return "allowed";
}

function withOwner(text: string, owner: string): string {
  return text.replaceAll("{owner}", owner);
}

/** What an ability does, with the owner named. */
export function abilitySays(ability: Ability, owner: string): string {
  return withOwner(ability.says, owner);
}

/** One ability's arguments, for the model: "date (the day as YYYY-MM-DD), timezone? (...)". */
export function abilityArgs(ability: Ability, owner: string): string {
  return ability.args.map((arg) => `${arg.name}${arg.required ? "" : "?"} (${withOwner(arg.says, owner)})`).join(", ");
}

/**
 * The decision as a sentence the owner would say, for the model's list and
 * the owner's settings: what the level lets through, or why nothing does.
 */
export function decisionSentence(decision: Decision, owner: string, ability: Ability | null = abilityById(decision.ability)): string {
  switch (decision.reason) {
    case "none":
      return `nothing from ${owner}'s ${scopeNoun(decision.scope)} here`;
    case "not_connected":
      return `${owner} has not connected ${ability?.pluginName ?? "the source"}, so there is nothing to share`;
    case "ask_owner":
      return `needs ${owner}'s approval each time`;
    case "allowed": {
      const text = ability?.levels[decision.level as DataLevel];
      return text ? withOwner(text, owner) : `shares at level ${decision.level}`;
    }
  }
}

/**
 * A sentence in the owner's own voice, for their settings: "{owner}'s
 * email" reads "your email", "{owner} is busy" reads "you are busy".
 */
export function inOwnerVoice(text: string): string {
  return text.replaceAll("{owner}'s", "your").replaceAll("{owner} is", "you are").replaceAll("{owner}", "you");
}

/** The decision a level alone implies, before any sign-in is looked at: what a settings page shows. */
export function decisionAt(ability: Ability, level: Level): Decision {
  return { ability: ability.id, scope: ability.scope, level, reason: decideReason(level, true) };
}

/**
 * The names of the arguments a call supplied, for the audit log and an
 * approval row: which fields, never their values (a date or a query is
 * the asker's business and a message id could name the owner's data).
 */
export function argKeysOf(args: unknown): string[] {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  return Object.keys(args)
    .filter((key) => (args as Record<string, unknown>)[key] !== undefined)
    .sort();
}

/** How much of one string field a level hands over, and how many items of one list. */
export const STRING_MAX = 4000;
export const LIST_MAX = 20;

/**
 * The part of a structured answer a level keeps: the fields named by the
 * paths, nothing else. A path is dotted, `[]` steps into every item of a
 * list, and `|name` keeps only the display name of a "Name <address>"
 * value. Strings are cut at STRING_MAX and lists at LIST_MAX, so no level
 * hands over a whole mailbox. Nothing kept reads as an empty object.
 */
export function keepPaths(value: unknown, paths: readonly string[]): unknown {
  // "*": everything, as the tool returned it, within the caps.
  if (paths.includes("*")) return leaf(value, undefined);
  const out: Record<string, unknown> = {};
  for (const path of paths) {
    const [steps, transform] = path.split("|");
    graft(value, out, steps.split("."), transform);
  }
  return out;
}

function graft(from: unknown, into: Record<string, unknown>, steps: string[], transform: string | undefined): void {
  const [step, ...rest] = steps;
  if (!step || typeof from !== "object" || from === null) return;
  const list = step.endsWith("[]");
  const key = list ? step.slice(0, -2) : step;
  const value = (from as Record<string, unknown>)[key];
  if (value === undefined) return;
  if (list) {
    if (!Array.isArray(value)) return;
    const items = value.slice(0, LIST_MAX);
    const existing = Array.isArray(into[key]) ? (into[key] as Record<string, unknown>[]) : items.map(() => ({}));
    if (rest.length === 0) {
      into[key] = items.map((item) => leaf(item, transform));
      return;
    }
    items.forEach((item, i) => graft(item, existing[i], rest, transform));
    into[key] = existing;
    return;
  }
  if (rest.length === 0) {
    into[key] = leaf(value, transform);
    return;
  }
  const child = typeof into[key] === "object" && into[key] !== null ? (into[key] as Record<string, unknown>) : {};
  graft(value, child, rest, transform);
  into[key] = child;
}

function leaf(value: unknown, transform: string | undefined): unknown {
  if (typeof value === "string") {
    const text = transform === "name" ? displayName(value) : value;
    return text.length > STRING_MAX ? `${text.slice(0, STRING_MAX)} [cut after ${STRING_MAX} characters]` : text;
  }
  if (Array.isArray(value)) return value.slice(0, LIST_MAX).map((item) => leaf(item, transform));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, leaf(item, transform)]));
  }
  return value;
}

/** The name in "Name <address>", or the part before the @ when there is only an address. */
export function displayName(value: string): string {
  const named = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(value);
  if (named && named[1].trim()) return named[1].trim();
  const bare = value.replace(/[<>]/g, "").trim();
  const at = bare.indexOf("@");
  return at > 0 ? bare.slice(0, at) : bare;
}

/**
 * The MCP tool's arguments from the model's: a string value names one of
 * the ability's arguments and takes what the model gave (a missing
 * required one is an error the caller reports); any other value is fixed.
 */
export function mcpInput(ability: Ability, args: Record<string, unknown>): { input: Record<string, unknown>; missing: string[] } {
  const input: Record<string, unknown> = {};
  const missing: string[] = [];
  const mine = new Map(ability.args.map((arg) => [arg.name, arg]));
  for (const [key, value] of Object.entries(ability.mcp?.input ?? {})) {
    const arg = typeof value === "string" ? mine.get(value) : undefined;
    if (!arg) {
      input[key] = value;
      continue;
    }
    const given = args[arg.name];
    if (typeof given === "string" && given.trim()) input[key] = given.trim().slice(0, 500);
    else if (given !== undefined && given !== null && typeof given !== "string") input[key] = given;
    else if (arg.required) missing.push(arg.name);
  }
  return { input, missing };
}
