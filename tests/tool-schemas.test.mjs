import { expect, spyOn, test } from "bun:test";
import { getCurrentTools, normalizeContext } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/index.js";
import { openAICompletionsApi } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.lazy.js";
import { openrouterProvider } from "../apps/agents/flue/node_modules/@earendil-works/pi-ai/dist/providers/openrouter.js";
import { portableTools, withToolCap } from "../apps/agents/flue/src/providers.ts";
import { portableSchema } from "../apps/agents/flue/src/tool-schemas.ts";

// A mate with Canva stopped answering in a channel: its turn was sent to a
// provider (OpenInference, for z-ai/glm-5.3-flash) that refuses a whole
// request, HTTP 400, when a tool's schema has a pattern with lookaround,
// which Canva's import-design-from-url has on its url. Such a pattern is
// now left out of what a model is sent (apps/agents/flue/src/tool-schemas.ts);
// the plugin's server still checks the argument when the tool is called.

// The schema that failed, as Canva's server sent it on 2026-11-16.
const canvaImport = {
  type: "object",
  properties: {
    url: {
      type: "string",
      format: "uri",
      pattern: "^https:\\/\\/(?!.*canva\\.com\\/design\\/)(?!.*files\\.oaiusercontent\\.com)(?!.*cdn\\.openai\\.com).*",
      description: "Existing public HTTPS URL for the source to convert.",
    },
    name: { type: "string", description: "Name for the new Canva design." },
  },
  required: ["url", "name"],
  additionalProperties: false,
  $schema: "http://json-schema.org/draft-07/schema#",
};

test("the pattern that failed is left out, and the rest of the schema stays", () => {
  const dropped = [];
  const cleaned = portableSchema(canvaImport, dropped);
  expect(dropped).toEqual(["url"]);
  expect(cleaned.properties.url).toEqual({
    type: "string",
    format: "uri",
    description: "Existing public HTTPS URL for the source to convert.",
  });
  expect(cleaned.properties.name).toBe(canvaImport.properties.name);
  expect(cleaned.required).toEqual(["url", "name"]);
  // The schema it was given is not changed.
  expect(canvaImport.properties.url.pattern).toContain("(?!");
});

test("every kind of lookaround is left out; an ordinary pattern is kept", () => {
  for (const pattern of ["^(?=.*a).*$", "^(?!no).*$", "(?<=x)y", "(?<!x)y"]) {
    expect(portableSchema({ type: "string", pattern })).toEqual({ type: "string" });
  }
  for (const pattern of ["^https://.*", "^[a-z]+(?:-[a-z]+)*$", "^(?<year>\\d{4})$", "a|b"]) {
    const schema = { type: "string", pattern };
    expect(portableSchema(schema)).toBe(schema);
  }
});

test("a schema with nothing to drop comes back as the same object", () => {
  const schema = { type: "object", properties: { q: { type: "string", pattern: "^\\w+$" }, n: { type: "number" } } };
  expect(portableSchema(schema)).toBe(schema);
});

test("a parameter named pattern is a parameter, not the keyword", () => {
  // grep takes a `pattern`; its value is a schema and stays, whatever it describes.
  const schema = {
    type: "object",
    properties: { pattern: { type: "string", description: "A regex such as (?!foo)bar" }, path: { type: "string" } },
    required: ["pattern"],
  };
  expect(portableSchema(schema)).toBe(schema);
});

test("patterns are found at any depth: items, unions and definitions", () => {
  const bad = { type: "string", pattern: "^(?!x).*" };
  const dropped = [];
  const cleaned = portableSchema(
    {
      type: "object",
      properties: {
        list: { type: "array", items: bad },
        either: { anyOf: [bad, { type: "number" }] },
        nested: { type: "object", properties: { deep: bad } },
      },
      $defs: { thing: bad },
    },
    dropped,
  );
  expect(cleaned.properties.list.items).toEqual({ type: "string" });
  expect(cleaned.properties.either.anyOf).toEqual([{ type: "string" }, { type: "number" }]);
  expect(cleaned.properties.nested.properties.deep).toEqual({ type: "string" });
  expect(cleaned.$defs.thing).toEqual({ type: "string" });
  expect(dropped).toEqual(["list[]", "either", "nested.deep", "thing"]);
});

test("values that are not schemas are left alone", () => {
  // An enum, a default or an example may hold anything, a lookaround included.
  const schema = { type: "string", enum: ["(?!a)"], default: "(?=b)", examples: [{ pattern: "(?!c)" }] };
  expect(portableSchema(schema)).toBe(schema);
  expect(portableSchema(undefined)).toBeUndefined();
  expect(portableSchema(true)).toBe(true);
});

const tool = (name, parameters = { type: "object", properties: {} }) => ({ name, description: name, parameters });
const request = (tools, messages = []) => normalizeContext({ systemPrompt: "You are a mate.", messages, tools });

test("a request's tools are cleaned, and only the ones that needed it", () => {
  const plain = tool("post_to_channel");
  const original = request([plain, tool("mcp__canva__import-design-from-url", canvaImport)]);
  const { context, dropped } = portableTools(original);
  expect(dropped).toEqual([{ tool: "mcp__canva__import-design-from-url", at: "url" }]);
  const sent = getCurrentTools(context.messages);
  expect(sent.map((t) => t.name)).toEqual(["post_to_channel", "mcp__canva__import-design-from-url"]);
  expect(JSON.stringify(sent)).not.toContain("(?!");
  expect(sent[0]).toBe(plain);
  // The agent's own transcript keeps the schema the tool was declared with.
  expect(JSON.stringify(getCurrentTools(original.messages))).toContain("(?!");
});

test("a request with nothing to clean is passed through untouched", () => {
  const original = request([tool("post_to_channel"), tool("grep", { type: "object", properties: { pattern: { type: "string" } } })]);
  const { context, dropped } = portableTools(original);
  expect(context).toBe(original);
  expect(dropped).toEqual([]);
});

// The request body the completions API builds, through the same API the
// openrouter provider is registered with (providers.ts install), aborted as
// soon as it is built so nothing leaves the machine.
test("the body sent to OpenRouter carries the tool without its pattern, and says so once", async () => {
  const model = openrouterProvider().getModels()[0];
  const context = request([tool("post_to_channel"), tool("mcp__canva__import-design-from-url", canvaImport)], [
    { role: "user", content: "hi", timestamp: 1 },
  ]);
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const build = async () => {
      const controller = new AbortController();
      let body;
      const stream = withToolCap(openAICompletionsApi()).streamSimple(model, context, {
        apiKey: "test",
        signal: controller.signal,
        onPayload: (payload) => {
          body = payload;
          controller.abort();
        },
      });
      await stream.result();
      return body;
    };
    const body = await build();
    const sent = body.tools.find((t) => t.function.name === "mcp__canva__import-design-from-url");
    expect(sent.function.parameters.properties.url).toEqual({
      type: "string",
      format: "uri",
      description: "Existing public HTTPS URL for the source to convert.",
    });
    expect(JSON.stringify(body.tools)).not.toContain("(?!");
    await build();
    const said = log.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith("[tool-schemas]"));
    expect(said).toEqual(['[tool-schemas] mcp__canva__import-design-from-url: left a lookaround pattern on "url" out of what models are sent']);
  } finally {
    log.mockRestore();
  }
});
