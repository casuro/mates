// One call to an MCP server from trusted code:
// initialize, then tools/call, over Streamable HTTP, with the owner's
// token. What comes back is the tool's structured result when the server
// gives one (Google's servers do, matching each tool's outputSchema), else
// its text. No server imports, so the tests can stub fetch.

export type McpCallResult = { structured: unknown; text: string; isError: boolean };

/** A tool as the server lists it, with its input schema as JSON text (Convex refuses "$" keys in a stored object). */
export type McpListedTool = { name: string; description?: string; inputSchema?: string };

type JsonRpcResponse = {
  result?: {
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
    isError?: boolean;
    tools?: { name: string; description?: string; inputSchema?: unknown }[];
    nextCursor?: string;
  };
  error?: { code?: number; message?: string };
};

const PROTOCOL = "2025-06-18";

async function post(url: string, token: string, session: string | null, body: unknown): Promise<{ json: JsonRpcResponse | null; session: string | null; status: number; text: string }> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(session ? { "Mcp-Session-Id": session } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const next = response.headers.get("mcp-session-id") ?? session;
  // A server may answer as one SSE event; the JSON is its data line.
  const data = text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim() : text;
  let json: JsonRpcResponse | null = null;
  try {
    json = data ? (JSON.parse(data) as JsonRpcResponse) : null;
  } catch {
    json = null;
  }
  return { json, session: next, status: response.status, text };
}

/** Thrown when the server refused the token: the caller treats it as a sign-in to refresh or give up on. */
export class McpSignInRefused extends Error {}

async function initialize(url: string, token: string): Promise<string | null> {
  const init = await post(url, token, null, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "casuro", version: "1" } },
  });
  if (init.status === 401 || init.status === 403) throw new McpSignInRefused(`HTTP ${init.status}`);
  if (!init.json?.result) throw new Error(`MCP initialize failed: HTTP ${init.status} ${init.text.slice(0, 200)}`);
  await post(url, token, init.session, { jsonrpc: "2.0", method: "notifications/initialized" });
  return init.session;
}

/** Every tool the server lists, across its pages. */
export async function listMcpTools(url: string, token: string): Promise<McpListedTool[]> {
  const session = await initialize(url, token);
  const tools: McpListedTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const list = await post(url, token, session, { jsonrpc: "2.0", id: 2 + page, method: "tools/list", params: cursor ? { cursor } : {} });
    if (list.status === 401 || list.status === 403) throw new McpSignInRefused(`HTTP ${list.status}`);
    const result = list.json?.result;
    if (!result) throw new Error(`MCP tools/list failed: HTTP ${list.status} ${list.text.slice(0, 200)}`);
    for (const tool of result.tools ?? []) {
      tools.push({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.inputSchema !== undefined ? { inputSchema: JSON.stringify(tool.inputSchema) } : {}),
      });
    }
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

/**
 * One tool call. A 401 or 403 is the sign-in's problem (McpSignInRefused);
 * a JSON-RPC error or an `isError` result is the tool's answer, returned
 * with `isError` so the caller can say so without reading the text as data.
 */
export async function callMcpTool(url: string, token: string, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
  const session = await initialize(url, token);
  const call = await post(url, token, session, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
  if (call.status === 401 || call.status === 403) throw new McpSignInRefused(`HTTP ${call.status}`);
  const result = call.json?.result;
  if (call.json?.error) return { structured: undefined, text: call.json.error.message ?? "The tool failed.", isError: true };
  if (!result) throw new Error(`MCP call failed: HTTP ${call.status} ${call.text.slice(0, 200)}`);
  const text = (result.content ?? []).filter((c) => c.type === "text" && c.text).map((c) => c.text as string).join("\n");
  return { structured: result.structuredContent, text, isError: result.isError === true };
}
