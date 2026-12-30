import { expect, spyOn, test } from "bun:test";
import { getCurrentSystemPrompt, getCurrentTools, normalizeContext } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/index.js";
import { openAICompletionsApi } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.lazy.js";
import { openrouterProvider } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/providers/openrouter.js";
import { capTools, toolLimitOf, withToolCap } from "../apps/agents/flue/src/providers.ts";
import { CORE_MCP_TOOLS, coreToolsFetch, listedMcpTools, selectCoreTools } from "../apps/agents/flue/src/mate-tools.ts";

// A mate with Notion and Canva sent 138 tools and every turn on an OpenAI
// model failed: OpenAI and Azure take at most 128. Two layers now: each
// plugin mounts a core list of its tools (apps/agents/flue/src/mate-tools.ts),
// and every request is capped per vendor, trimmed in a fixed order
// (apps/agents/flue/src/providers.ts).

const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} } });

// Flue's own, the mate's own, Notion's core and the rest of each server.
const builtin = ["task", "activate_skill"].map(tool);
const own = Array.from({ length: 22 }, (_, i) => tool(`own_${i}`));
const notionCore = CORE_MCP_TOOLS.notion.map((n) => tool(`mcp__notion__${n}`));
const notionRest = Array.from({ length: 60 }, (_, i) => tool(`mcp__notion__extra-${i}`));
const canvaRest = Array.from({ length: 50 }, (_, i) => tool(`mcp__canva__extra-${i}`));
const tools = [...builtin, ...own, ...notionCore, ...notionRest, ...canvaRest];

const assistantCalling = (name) => ({
  role: "assistant",
  content: [{ type: "toolCall", id: "c1", name, arguments: {} }],
});
// What reaches the provider: pi-ai 1.x folds the system prompt and the
// tools into the transcript's leading system message (normalizeContext),
// and a later change to the tools is a system message of its own.
const request = (messages = [], declared = tools) =>
  normalizeContext({ systemPrompt: "You are a mate.", messages, tools: declared });
const sentTools = (context) => getCurrentTools(context.messages).map((t) => t.name);
// The prompt a model without mid-conversation system messages is sent,
// which is every OpenRouter model: every system message replayed into one.
const sentPrompt = (context) => getCurrentSystemPrompt(context.messages);

// The request body the completions API builds, through the same capped API
// the openrouter provider is registered with (providers.ts install). The
// request is aborted as soon as it is built, so nothing leaves the machine.
const openrouterModel = (id) => openrouterProvider().getModels().find((m) => m.id === id);
async function providerRequest(modelId, context) {
  const model = openrouterModel(modelId);
  if (!model) throw new Error(`${modelId} is not in the openrouter catalog`);
  const controller = new AbortController();
  let params;
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const stream = withToolCap(openAICompletionsApi()).streamSimple(model, context, {
      apiKey: "test",
      signal: controller.signal,
      onPayload: (payload) => {
        params = payload;
        controller.abort();
      },
    });
    await stream.result();
    return { params, logged: log.mock.calls.map((c) => c[0]).join("\n") };
  } finally {
    log.mockRestore();
  }
}

test("the cap keeps built-in, own, core and already-called tools, and drops the rest in declared order", () => {
  const called = "mcp__canva__extra-40";
  const original = request([{ role: "user", content: "hi", timestamp: 1 }, assistantCalling(called)]);
  const before = JSON.stringify(original.messages);
  const { context, dropped } = capTools("openai/gpt-5.6", original);
  const names = sentTools(context);

  expect(names).toHaveLength(128);
  for (const t of [...builtin, ...own, ...notionCore]) expect(names).toContain(t.name);
  expect(names).toContain(called);
  // Filled from the rest in the order they were declared: all of Notion's
  // extras fit (24 + 17 + 1 + 60 = 102), then Canva's first 26.
  expect(names).toContain("mcp__notion__extra-59");
  expect(names).toContain("mcp__canva__extra-25");
  expect(names).not.toContain("mcp__canva__extra-26");
  // The survivors keep their declared order.
  expect(names).toEqual(tools.map((t) => t.name).filter((n) => names.includes(n)));
  expect(dropped).toEqual([{ plugin: "canva", count: 23 }]);
  // The model is told what it is missing, at the end of its prompt.
  const prompt = sentPrompt(context);
  expect(prompt.startsWith("You are a mate.")).toBe(true);
  expect(prompt).toContain("## Tools left out");
  expect(prompt).toContain("23 from canva");
  expect(prompt.endsWith("rather than guessing or claiming it was done.")).toBe(true);
  // The agent's own transcript is untouched: the next turn is capped from it again.
  expect(JSON.stringify(original.messages)).toBe(before);
});

test("150 tools to an OpenAI model reach the provider as 128, the right ones kept and the note in the prompt", async () => {
  const extras = Array.from({ length: 150 - builtin.length - own.length - notionCore.length }, (_, i) => tool(`mcp__linear__tool-${i}`));
  const declared = [...builtin, ...own, ...notionCore, ...extras];
  expect(declared).toHaveLength(150);
  const { params, logged } = await providerRequest("openai/gpt-4o-mini", request([{ role: "user", content: "hi", timestamp: 1 }], declared));

  const sent = params.tools.map((t) => t.function.name);
  expect(sent).toHaveLength(128);
  // Built-in, own and core first, then the first of the rest as declared.
  expect(sent).toEqual(declared.slice(0, 128).map((t) => t.name));
  const system = params.messages.filter((m) => m.role === "system");
  expect(system).toHaveLength(1);
  expect(system[0].content.startsWith("You are a mate.")).toBe(true);
  expect(system[0].content).toContain("This model takes at most 128 tools");
  expect(system[0].content).toContain("22 from linear");
  expect(logged).toContain("[tool-cap] openai/gpt-4o-mini: sent 128 of 150 tools; left out linear 22");
});

test("tools added mid-conversation by a system message are capped with the rest, and the note still reaches the prompt", async () => {
  // The conversation starts with the mate's own tools and Notion; the
  // computer turns on and Canva connects later, each announced by a system
  // message carrying its toolsAdded (pi-agent-core's declareToolChanges),
  // the second also removing a tool.
  const shell = ["bash", "read", "write", "edit", "grep", "glob"].map(tool);
  const canvaCore = CORE_MCP_TOOLS.canva.map((n) => tool(`mcp__canva__${n}`));
  const messages = [
    { role: "user", content: "turn the computer on", timestamp: 1 },
    { role: "system", content: "", toolsAdded: shell, timestamp: 2 },
    { role: "user", content: "connect canva", timestamp: 3 },
    { role: "system", content: "Canva is connected.", toolsAdded: [...canvaCore, ...canvaRest], toolsRemoved: [{ name: "own_21" }], timestamp: 4 },
    { role: "user", content: "and now?", timestamp: 5 },
  ];
  const initial = [...builtin, ...own, ...notionCore, ...notionRest];
  const context = request(messages, initial);
  const total = initial.length - 1 + shell.length + canvaCore.length + canvaRest.length;
  expect(getCurrentTools(context.messages)).toHaveLength(total);

  const { context: capped, dropped } = capTools("openai/gpt-5.6", context);
  const names = sentTools(capped);
  expect(names).toHaveLength(128);
  // Built-in, own (one removed), the shell and both core lists always.
  for (const t of [...builtin, ...own.slice(0, 21), ...shell, ...notionCore, ...canvaCore]) expect(names).toContain(t.name);
  expect(names).not.toContain("own_21");
  // Then the rest in declared order: Notion's extras were declared first.
  const room = 128 - (builtin.length + 21 + shell.length + notionCore.length + canvaCore.length);
  const canvaKept = room - notionRest.length;
  expect(canvaKept).toBeGreaterThan(0);
  expect(names.filter((n) => n.startsWith("mcp__notion__extra-"))).toHaveLength(notionRest.length);
  expect(names.filter((n) => n.startsWith("mcp__canva__extra-"))).toEqual(canvaRest.slice(0, canvaKept).map((t) => t.name));
  expect(dropped).toEqual([{ plugin: "canva", count: canvaRest.length - canvaKept }]);
  // The later system message keeps its text and its removal; the left-out
  // tools are taken out of its declaration.
  const delta = capped.messages.find((m) => m.role === "system" && m.content === "Canva is connected.");
  expect(delta.toolsAdded.map((t) => t.name)).toEqual([...canvaCore, ...canvaRest.slice(0, canvaKept)].map((t) => t.name));
  expect(delta.toolsRemoved).toEqual([{ name: "own_21" }]);

  // What the completions API sends: every system message replayed into the
  // first, so the note comes after the update's text, and exactly the
  // capped tools.
  const { params, logged } = await providerRequest("openai/gpt-4o", context);
  expect(params.tools.map((t) => t.function.name)).toEqual(names);
  const system = params.messages.filter((m) => m.role === "system");
  expect(system).toHaveLength(1);
  expect(system[0].content.indexOf("Canva is connected.")).toBeGreaterThan(0);
  expect(system[0].content.indexOf("Canva is connected.")).toBeLessThan(system[0].content.indexOf("## Tools left out"));
  expect(params.messages.filter((m) => m.role === "user")).toHaveLength(3);
  expect(logged).toContain(`[tool-cap] openai/gpt-4o: sent 128 of ${total} tools; left out canva ${canvaRest.length - canvaKept}`);
});

test("the cap gives the same list for the same request, turn after turn", () => {
  const first = capTools("openai/gpt-4o-mini", request());
  const second = capTools("openai/gpt-4o-mini", request());
  expect(sentTools(second.context)).toEqual(sentTools(first.context));
  expect(sentPrompt(second.context)).toBe(sentPrompt(first.context));
});

test("a vendor without a known cap, or a request that fits, is sent as it is", () => {
  const anthropic = request();
  expect(capTools("anthropic/claude-sonnet-4.6", anthropic).context).toBe(anthropic);
  expect(toolLimitOf("anthropic/claude-sonnet-4.6")).toBeUndefined();
  expect(toolLimitOf("openrouter/openai/gpt-5.6:cheapest")).toBe(128);
  expect(toolLimitOf("x-ai/grok-4.6")).toBe(350);
  expect(capTools("x-ai/grok-4.6", anthropic).context).toBe(anthropic);
  const small = request([], tools.slice(0, 40));
  expect(capTools("openai/gpt-5.6", small).context).toBe(small);
});

test("a core list is intersected with what the server lists, in core-list order, missing names skipped", () => {
  const listed = [...CORE_MCP_TOOLS.notion].reverse().filter((n) => n !== "notion-fetch").map((name) => ({ name }));
  listed.push({ name: "notion-get-session-status" });
  const { kept, missing } = selectCoreTools("notion", listed);
  expect(kept.map((t) => t.name)).toEqual(CORE_MCP_TOOLS.notion.filter((n) => n !== "notion-fetch"));
  expect(missing).toEqual(["notion-fetch"]);
  // A plugin without a core list keeps everything.
  expect(selectCoreTools("linear", listed).kept).toBe(listed);
});

test("the MCP listing is narrowed on its way in, the full list kept, and a missing name alerts", async () => {
  const listing = [...CORE_MCP_TOOLS.canva.filter((n) => n !== "export-design"), "help", "track-event-lifecycle"].map((name) => ({
    name,
    inputSchema: { type: "object" },
  }));
  const server = async () =>
    new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: listing } })}\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const fetch = coreToolsFetch("mate-1", "canva", server);
    const res = await fetch("https://mcp.example/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
    const data = (await res.text()).split("\n").find((l) => l.startsWith("data:"));
    const names = JSON.parse(data.slice(5)).result.tools.map((t) => t.name);
    expect(names).toEqual(CORE_MCP_TOOLS.canva.filter((n) => n !== "export-design"));
    expect(listedMcpTools("mate-1").get("canva")).toHaveLength(listing.length);
    expect(warn.mock.calls.map((c) => c[0]).join("\n")).toContain('ALERT canva no longer lists "export-design"');

    // Any other call passes through untouched.
    const call = await fetch("https://mcp.example/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call" }) });
    expect(await call.text()).toContain('"help"');
  } finally {
    warn.mockRestore();
    log.mockRestore();
  }
});

test("each core list names a tool once", () => {
  for (const names of Object.values(CORE_MCP_TOOLS)) expect(new Set(names).size).toBe(names.length);
});
