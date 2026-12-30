// What a mate's tool list is made of, and which of a plugin's tools the
// model is shown. A server like Notion's lists sixty-five tools; sent whole,
// two plugins and the mate's own tools pass the 128 that OpenAI, Azure and
// Mistral accept, and every turn on those models fails. Most of a server's
// tools are admin, session and bulk tools a mate rarely needs, so each
// plugin mounts a core list, and the model finds the rest with find_tools
// and runs them with call_tool.

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { validateToolArguments, type JsonObject } from "@earendil-works/pi-ai";
import { CORE_MCP_TOOLS, selectCoreTools } from "./mcp-core-tools";

export { CORE_MCP_TOOLS, selectCoreTools };

// The tools Flue itself adds: the sandbox's shell and files, and the
// framework's own. Fixed by the runtime version (@flue/runtime 2.0.3).
const BUILTIN_TOOLS = new Set([
  "bash",
  "read",
  "write",
  "edit",
  "grep",
  "glob",
  "task",
  "activate_skill",
  "read_skill_resource",
  "finish",
  "give_up",
]);

export type ToolGroup =
  | { group: "builtin" }
  | { group: "own" }
  | { group: "plugin"; plugin: string; tool: string; core: boolean };

/**
 * Which part of an agent's tool list a tool belongs to, from its name
 * alone: Flue's built-in tools, an MCP plugin's (mcp__<plugin>__<tool>),
 * and everything else, which is the agent's own useTool tools.
 */
export function classifyTool(name: string): ToolGroup {
  const plugin = /^mcp__(.+?)__(.+)$/.exec(name);
  if (plugin) {
    const [, id, tool] = plugin;
    return { group: "plugin", plugin: id, tool, core: isCore(id, tool) };
  }
  return BUILTIN_TOOLS.has(name) ? { group: "builtin" } : { group: "own" };
}

// Mounted names are sanitized by the runtime (anything outside
// [A-Za-z0-9_-] becomes "_"), so the core lists are compared the same way.
const sanitize = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
const coreByPlugin = new Map(
  Object.entries(CORE_MCP_TOOLS).map(([id, names]) => [sanitize(id), new Set(names.map(sanitize))]),
);
const isCore = (plugin: string, tool: string) => coreByPlugin.get(plugin)?.has(tool) ?? false;

/** The name a plugin's tool is mounted under: mcp__<plugin>__<tool>. */
export const mountedName = (plugin: string, tool: string) => `mcp__${sanitize(plugin)}__${sanitize(tool)}`;

/**
 * A plugin tool that is not mounted, but found with find_tools and run with
 * call_tool: off its plugin's core list. A plugin without a core list
 * mounts everything.
 */
export function isDiscoverable(name: string): boolean {
  const kind = classifyTool(name);
  return kind.group === "plugin" && !kind.core && coreByPlugin.has(kind.plugin);
}

// ---- the live listing ---------------------------------------------------------

/** A tool as an MCP server lists it. */
export interface ListedMcpTool {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
}

interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  items?: JsonSchema;
}

// Every tool each connected server listed, by conversation and plugin, kept
// whole though only the core list mounts: what find_tools searches and
// call_tool checks against. Refreshed whenever the runtime lists a server's
// tools, which is once per connection.
const listings = new Map<string, Map<string, ListedMcpTool[]>>();

/** The full listings of a conversation's connected servers, by plugin id. */
export function listedMcpTools(conversationId: string): ReadonlyMap<string, ListedMcpTool[]> {
  return listings.get(conversationId) ?? new Map();
}

interface JsonRpcMessage {
  id?: unknown;
  result?: { tools?: ListedMcpTool[]; nextCursor?: string };
}

// Why a conversation's plugin calls are refused right now, if they are: a
// turn that read other people's Slack messages (agents/mate.ts). Flue
// keeps a connection's mcp__ tools mounted until the turn ends, so the
// refusal is here, on the way to the server. Mirrors the mate's durable
// flag: set from every render (Flue renders before each model call) and by
// the read tool itself.
/** A refusal: a fixed reason, or one decided at the call (an audience that may have changed). */
type Refusal = string | (() => Promise<string | null>);
const refusedCalls = new Map<string, Refusal>();

export const SHARED_SLACK_REFUSAL = "Not available on this turn: it read other people's Slack messages. Ask the owner to send a new message for this.";

/** Refuse (a reason) or allow (null) this conversation's plugin tool calls from now on. */
export function refusePluginCalls(conversationId: string, reason: Refusal | null): void {
  if (reason) refusedCalls.set(conversationId, reason);
  else refusedCalls.delete(conversationId);
}

/** The reason a conversation's plugin calls are refused right now, or null. */
export async function pluginCallRefusal(conversationId: string): Promise<string | null> {
  const refused = refusedCalls.get(conversationId);
  if (!refused) return null;
  return typeof refused === "string" ? refused : await refused();
}

/** The tools/call requests in a JSON-RPC body, by id. */
function toolCalls(init?: RequestInit): { id: unknown }[] {
  if (typeof init?.body !== "string") return [];
  try {
    const body = JSON.parse(init.body) as { method?: unknown; id?: unknown } | { method?: unknown; id?: unknown }[];
    return (Array.isArray(body) ? body : [body]).filter((message) => message.method === "tools/call").map((message) => ({ id: message.id }));
  } catch {
    return [];
  }
}

/** The server's answer as the runtime reads it, without asking the server: a tool error. */
function refusal(calls: { id: unknown }[], reason: string): Response {
  const answers = calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: reason }], isError: true } }));
  return new Response(JSON.stringify(answers.length === 1 ? answers[0] : answers), { status: 200, headers: { "content-type": "application/json" } });
}

/**
 * A fetch for an MCP connection that mounts only a plugin's core tools.
 * The runtime lists the server's tools once per connection and mounts
 * whatever the listing holds; this narrows the listing on its way in, so
 * the runtime keeps everything else it does for the connection (the token
 * resolved per request, an optional server failing alone, the calls
 * themselves) and the core list is checked against what the server really
 * has, every time it connects. Passing the list as `tools` instead would
 * make a renamed tool a hard error that unmounts the whole plugin.
 */
export function coreToolsFetch(conversationId: string, pluginId: string, base: typeof fetch = fetch): typeof fetch {
  // The listing so far, across pages, while one is being read.
  let pages: ListedMcpTool[] = [];
  const narrow = (message: JsonRpcMessage): JsonRpcMessage => {
    const listed = message.result?.tools;
    if (!message.result || !Array.isArray(listed)) return message;
    pages.push(...listed);
    const { kept } = selectCoreTools(pluginId, listed);
    if (message.result.nextCursor === undefined) settle();
    return { ...message, result: { ...message.result, tools: kept } };
  };
  const settle = () => {
    const all = pages;
    pages = [];
    const byPlugin = listings.get(conversationId) ?? new Map<string, ListedMcpTool[]>();
    byPlugin.set(pluginId, all);
    listings.set(conversationId, byPlugin);
    const { kept, missing } = selectCoreTools(pluginId, all);
    console.log(
      CORE_MCP_TOOLS[pluginId]
        ? `[mcp-tools] ${conversationId} ${pluginId}: mounted ${kept.length} of ${all.length} (core list)`
        : `[mcp-tools] ${conversationId} ${pluginId}: mounted all ${all.length} (no core list)`,
    );
    for (const name of missing) {
      console.warn(
        `[mcp-tools] ALERT ${pluginId} no longer lists "${name}" from its core list; mounting the rest. Update CORE_MCP_TOOLS in apps/agents/flue/src/mcp-core-tools.ts.`,
      );
    }
  };

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const calls = refusedCalls.has(conversationId) ? toolCalls(init) : [];
    const refused = calls.length > 0 ? await pluginCallRefusal(conversationId) : null;
    if (refused) {
      console.log(`[mcp-tools] ${conversationId} ${pluginId}: refused ${calls.length} call(s): ${refused.slice(0, 60)}`);
      return refusal(calls, refused);
    }
    const response = await base(input, init);
    if (!isToolsList(init) || !response.ok) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const type = headers.get("content-type") ?? "";
    if (type.includes("text/event-stream") && response.body) {
      return new Response(response.body.pipeThrough(eventRewriter(narrow)), { status: response.status, headers });
    }
    if (type.includes("application/json")) {
      const body = (await response.json()) as JsonRpcMessage | JsonRpcMessage[];
      const narrowed = Array.isArray(body) ? body.map(narrow) : narrow(body);
      return new Response(JSON.stringify(narrowed), { status: response.status, headers });
    }
    return response;
  }) as typeof fetch;
}

function isToolsList(init?: RequestInit): boolean {
  if (typeof init?.body !== "string") return false;
  try {
    const body = JSON.parse(init.body) as { method?: unknown } | { method?: unknown }[];
    return (Array.isArray(body) ? body : [body]).some((message) => message.method === "tools/list");
  } catch {
    return false;
  }
}

/** Rewrites the JSON-RPC message in each server-sent event; other lines pass through. */
function eventRewriter(rewrite: (message: JsonRpcMessage) => JsonRpcMessage): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const emit = (event: string, controller: TransformStreamDefaultController<Uint8Array>) => {
    const lines = event.split(/\r?\n/);
    const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart());
    let out = event;
    if (data.length > 0) {
      try {
        const message = JSON.parse(data.join("\n")) as JsonRpcMessage;
        const rest = lines.filter((line) => !line.startsWith("data:"));
        out = [...rest, `data: ${JSON.stringify(rewrite(message))}`].join("\n");
      } catch {
        // Not JSON: passed on untouched.
      }
    }
    controller.enqueue(encoder.encode(`${out}\n\n`));
  };
  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      let end: RegExpExecArray | null;
      while ((end = /\r?\n\r?\n/.exec(buffer))) {
        emit(buffer.slice(0, end.index), controller);
        buffer = buffer.slice(end.index + end[0].length);
      }
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer.trim()) emit(buffer, controller);
    },
  });
}

// ---- find_tools -----------------------------------------------------------------

export const FIND_TOOLS = "find_tools";

/** A tool find_tools turned up. */
export interface FoundTool {
  plugin: string;
  tool: ListedMcpTool;
  /** The name it runs under: mcp__<plugin>__<tool>. */
  name: string;
}

// Words that say nothing about which tool is meant.
const STOP_WORDS = new Set(
  "a am an and any are as at be by can do does for from get how i in is it its me my of on or our please that the this to use used using want what when which with you your".split(" "),
);

// What people ask for, in the words tools are described with. Small on
// purpose: a word missing here costs a search, and the model can search
// again in other words.
const SYNONYMS: Record<string, string[]> = {
  schedule: ["calendar", "event", "create"],
  meeting: ["calendar", "event"],
  meetings: ["calendar", "event"],
  appointment: ["calendar", "event"],
  book: ["calendar", "event", "create"],
  teamspace: ["team"],
  teamspaces: ["team"],
  member: ["user"],
  members: ["user"],
  people: ["user"],
  person: ["user"],
  colleague: ["user", "coworker"],
  colleagues: ["user", "coworker"],
  download: ["export"],
  pdf: ["export", "format"],
  favourite: ["favorite"],
  favourites: ["favorite"],
  starred: ["favorite"],
  backlink: ["backlinks", "link", "mention"],
  links: ["backlinks", "link"],
  mentions: ["backlinks", "mention"],
  remove: ["delete"],
  trash: ["delete"],
  react: ["reaction", "emoji"],
  emoji: ["reaction"],
  slides: ["presentation"],
  deck: ["presentation"],
  speaker: ["presenter", "notes"],
  copy: ["duplicate", "copy"],
  clone: ["duplicate", "copy"],
  who: ["self", "authenticated"],
  whoami: ["self", "authenticated"],
  account: ["self", "workspace", "authenticated"],
  directory: ["folder"],
  file: ["move", "folder"],
};

function words(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

// A light stemmer, enough that "listing", "lists" and "list", or
// "created" and "create", meet.
function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

interface IndexedTool {
  found: FoundTool;
  terms: Map<string, number>;
  length: number;
}

// One index per listing: a new listing is a new array, so a server listed
// again is indexed again on the next search, and an old one is let go.
const indexes = new WeakMap<ListedMcpTool[], IndexedTool[]>();

function indexListing(plugin: string, listed: ListedMcpTool[]): IndexedTool[] {
  const cached = indexes.get(listed);
  if (cached) return cached;
  const indexed = listed.map((tool) => {
    const args = Object.entries(tool.inputSchema?.properties ?? {});
    // The name counts three times over the rest: a tool is best known by it.
    const text = [
      tool.name,
      tool.name,
      tool.name,
      plugin,
      tool.description ?? "",
      ...args.map(([arg, schema]) => `${arg} ${schema.description ?? ""}`),
    ].join(" ");
    const terms = new Map<string, number>();
    const all = words(text).map(stem);
    for (const term of all) terms.set(term, (terms.get(term) ?? 0) + 1);
    return { found: { plugin, tool, name: mountedName(plugin, tool.name) }, terms, length: all.length };
  });
  indexes.set(listed, indexed);
  return indexed;
}

/**
 * The listed tools that best match a query, best first, by BM25 over each
 * tool's name, description and arguments: at most `limit`, none of the
 * excluded, and none scoring under half the best. A query that is a
 * tool's own name finds that tool first.
 */
export function findTools(
  listingsByPlugin: ReadonlyMap<string, ListedMcpTool[]>,
  query: string,
  options: { exclude?: (name: string) => boolean; limit?: number } = {},
): FoundTool[] {
  const { exclude = () => false, limit = 5 } = options;
  const corpus = [...listingsByPlugin].flatMap(([plugin, listed]) => indexListing(plugin, listed));
  if (corpus.length === 0) return [];

  const asked = query.trim();
  const exact = corpus.filter(({ found }) => found.tool.name === asked || found.name === asked);
  const raw = words(query);
  const terms = [...new Set([...raw, ...raw.flatMap((word) => SYNONYMS[word] ?? [])].map(stem))];

  const k1 = 1.2;
  const b = 0.75;
  const averageLength = corpus.reduce((sum, doc) => sum + doc.length, 0) / corpus.length;
  const idf = new Map(
    terms.map((term) => {
      const n = corpus.filter((doc) => doc.terms.has(term)).length;
      return [term, Math.log(1 + (corpus.length - n + 0.5) / (n + 0.5))];
    }),
  );
  const scored = corpus
    .map((doc) => {
      let score = 0;
      for (const term of terms) {
        const tf = doc.terms.get(term) ?? 0;
        if (tf > 0) score += (idf.get(term) ?? 0) * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / averageLength)));
      }
      return { doc, score };
    })
    .filter(({ score }) => score > 0)
    .sort((x, y) => y.score - x.score);
  // A tool that scores under half the best is a weak match on a common
  // word ("list", "page"); offering it costs the model a tool to read.
  const best = scored[0]?.score ?? 0;
  const strong = scored.filter(({ score }) => score >= best / 2);

  const results = [...exact.map((doc) => doc.found), ...strong.map(({ doc }) => doc.found)];
  const seen = new Set<string>();
  return results
    .filter((found) => !exclude(found.name) && !seen.has(found.name) && seen.add(found.name))
    .slice(0, limit);
}

/** A tool's description cut to its first sentence. */
function firstSentence(text: string | undefined, max = 180): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  const sentence = /^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat;
  return sentence.length > max ? `${sentence.slice(0, max - 3)}...` : sentence;
}

function typeOf(schema: JsonSchema): string {
  if (schema.enum) return schema.enum.slice(0, 4).map((value) => JSON.stringify(value)).join(" | ") + (schema.enum.length > 4 ? " | ..." : "");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  if (schema.type === "array" && schema.items?.type && typeof schema.items.type === "string") return `${schema.items.type}[]`;
  if (schema.type) return schema.type;
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return [...new Set(options.map(typeOf))].join(" | ");
  return "any";
}

/** A tool's arguments in a line: name: type, required ones marked. */
export function argSummary(schema: JsonSchema | undefined, max = 8): string {
  const properties = Object.entries(schema?.properties ?? {});
  if (properties.length === 0) return "none";
  const required = new Set(schema?.required ?? []);
  const shown = properties.slice(0, max).map(([name, property]) => `${name}${required.has(name) ? "" : "?"}: ${typeOf(property)}`);
  return shown.join(", ") + (properties.length > max ? `, and ${properties.length - max} more` : "");
}

/** What find_tools answers with: one line per tool, and how to run one. */
export function describeFound(found: FoundTool[]): string {
  const lines = found.map(
    ({ plugin, tool, name }) => `- ${name} (${plugin}) - ${firstSentence(tool.description)} Arguments: ${argSummary(tool.inputSchema)}.`,
  );
  const how =
    'Run the one that fits with call_tool({ plugin, name, args }), where name is the part after the second "__" (for mcp__notion__notion-get-teams: plugin "notion", name "notion-get-teams"). Arguments marked ? are optional.';
  return `${lines.join("\n")}\n\n${how}`;
}

/** What find_tools answers when nothing matched: what can be searched. */
export function describeNoMatch(listingsByPlugin: ReadonlyMap<string, ListedMcpTool[]>, query: string): string {
  if (listingsByPlugin.size === 0) return "No integration is connected right now, so there are no tools to search.";
  const plugins = [...listingsByPlugin].map(([plugin, listed]) => `${plugin} (${listed.length} tools)`).join(", ");
  return `No tool matched "${query}" beyond the ones you already have. Connected: ${plugins}. Search again in other words (what the tool does, or what it works on), or by a tool's name.`;
}

// ---- call_tool --------------------------------------------------------------------

/**
 * Checks call_tool's arguments against the tool's listed input schema, the
 * same check the runtime applies to a mounted tool's, and answers with the
 * schema when they do not fit, so the model can correct the call.
 */
export function checkArgs(
  tool: ListedMcpTool,
  args: unknown,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const parameters = { type: "object", properties: {}, ...tool.inputSchema };
  const input = args ?? {};
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: `args must be an object.\n\nThe input schema of ${tool.name}:\n${JSON.stringify(parameters)}` };
  }
  try {
    const checked = validateToolArguments(
      { name: tool.name, description: tool.description ?? "", parameters: parameters as never },
      // The arguments came in the model's tool call, parsed from JSON, so
      // every value in them is a JSON value.
      { type: "toolCall", id: "call_tool", name: tool.name, arguments: input as JsonObject },
    ) as Record<string, unknown>;
    return { ok: true, args: checked };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `${message}\n\nThe input schema of ${tool.name}:\n${JSON.stringify(parameters)}` };
  }
}

// One client per conversation and plugin, for call_tool. The runtime's own
// connection does not expose a call to code, only to the model, so this is
// a second connection with the same token resolver: fetched per request,
// refreshed in Convex when it is about to expire.
const clients = new Map<string, Promise<Client>>();

async function clientFor(key: string, url: string, token: () => Promise<string>): Promise<Client> {
  const cached = clients.get(key);
  if (cached) return cached;
  const connecting = (async () => {
    const client = new Client({ name: "casuro-mate", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider: { token, onUnauthorized: async () => {} } }));
    return client;
  })();
  clients.set(key, connecting);
  connecting.catch(() => clients.delete(key));
  return connecting;
}

/** Runs a listed tool on its plugin's server and returns what it answered as text; a tool error throws. */
export async function callMcpTool(
  conversationId: string,
  server: { pluginId: string; url: string },
  token: () => Promise<string>,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const key = `${conversationId}:${server.pluginId}`;
  const call = async () => (await clientFor(key, server.url, token)).callTool({ name, arguments: args });
  let result: Awaited<ReturnType<typeof call>>;
  try {
    result = await call();
  } catch (error) {
    // A session the server forgot (a restart on its side): reconnect once.
    clients.delete(key);
    if (error instanceof Error && /session|not connected|404/i.test(error.message)) result = await call();
    else throw error;
  }
  const parts: string[] = [];
  if (result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
  for (const item of result.content ?? []) {
    if (item.type === "text") parts.push(item.text);
    else if (item.type === "resource" && "text" in item.resource) parts.push(item.resource.text);
    else parts.push(`[${item.type}]`);
  }
  const text = parts.filter(Boolean).join("\n\n") || "(the tool returned nothing)";
  if (result.isError) throw new Error(text);
  return text;
}
