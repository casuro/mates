import { createProvider, getCurrentTools, normalizeContext } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { Api, Message, Model, ProviderStreams, Tool, TranscriptContext } from "@earendil-works/pi-ai";
import { setProvider } from "@flue/runtime";
import { classifyTool } from "./mate-tools";
import { portableSchema } from "./tool-schemas";
import { CHEAPEST_VARIANT, baseModelId } from "./hosts";

// Pi's builtin OpenRouter catalog lags OpenRouter (0.83 predated the GLM 5.x
// line), and an unknown model id fails fast at render time. Re-register the
// openrouter provider with the builtin catalog plus the models Casuro's
// registry can resolve to (convex/lib/ai/catalog.ts), declared the way they
// were measured to work. Imported for its side effect at the top of app.ts,
// before any agent runs.
const base = openrouterProvider();

// A note on `reasoning: false` below. Several of these models reason on
// every call and OpenRouter refuses to turn it off - "Reasoning is
// mandatory for this endpoint and cannot be disabled", on every provider
// serving them (measured: GLM 5.3 Flash, Gemini 3.7 Flash, Grok 4.6,
// Qwen 3.8, Muse Spark). Declaring them as reasoning
// models would make pi-ai send `reasoning: {effort: "none"}` when an
// agent asks for thinking off, and every such call would fail with a 400.
// `reasoning: false` keeps the flag off the request, which is the only
// thing that works. The reasoning still happens; it just cannot be
// stopped from here.

// Every model is registered twice: as itself and as its ":cheapest"
// variant, the one agents whose work nobody watches run on (./hosts.ts).
// The variant has to be a model the provider knows, or pi-ai's fail-fast
// unknown-model check stops the turn before it is sent.
type ProviderModel = ReturnType<typeof base.getModels>[number];
const withHostVariants = (models: ProviderModel[]): ProviderModel[] =>
  models.flatMap((m) => [
    m,
    { ...m, id: `${m.id}${CHEAPEST_VARIANT}`, name: `${m.name} (cheapest host)` },
  ]);

/**
 * A model as Casuro's registry describes it (convex/lib/ai/dynamicModels.ts
 * ModelSpec): what OpenRouter says the model is, with the fields a pi-ai
 * Model needs. Carried in a mate's seed for every model the mate may run
 * on, so an admin enabling a model on the AI Models page is enough to run
 * it here without a deploy.
 */
export interface RegistryModelSpec {
  id: string;
  name: string;
  contextLength?: number;
  maxCompletionTokens?: number;
  inputModalities: string[];
  supportsReasoning: boolean;
  price1mInput: number;
  price1mOutput: number;
  price1mCacheRead?: number;
  price1mCacheWrite?: number;
  /** The model puts pictures in its own reply (./drawn-images.ts). */
  drawsImages?: boolean;
}

// Models registered from seeds, by id. setProvider replaces the whole
// provider rather than adding to it, so re-registering means rebuilding
// the list: the built-in catalog, the curated entries below, then these.
const fromRegistry = new Map<string, ProviderModel>();

// OpenRouter answers up to this many tokens for most models; a registry
// row without a stated cap gets the same bound the curated entries carry.
const DEFAULT_MAX_TOKENS = 32768;
const DEFAULT_CONTEXT_WINDOW = 128_000;

// Listed by pi-ai as able to turn thinking off, and refused by OpenRouter
// when asked to (its /models says `reasoning.mandatory`, read 2026-12-23).
const ALWAYS_THINKS = new Set(["openai/gpt-5.1-codex-mini"]);

function fromSpec(spec: RegistryModelSpec): ProviderModel {
  return {
    id: spec.id,
    name: spec.name,
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    provider: "openrouter",
    // Never a reasoning model here, whatever the registry says it accepts.
    // Declaring one makes pi-ai send `reasoning: {effort: "none"}` when a
    // turn asks for thinking off - every routed turn does - and the models
    // that reason regardless answer that with a 400 (see the note above).
    // Nobody has measured which of the registry's four hundred do, so none
    // of them get the flag: each runs at its own default, and the owner's
    // thinking level applies to the curated entries that declare it.
    reasoning: false,
    input: spec.inputModalities.includes("image") ? ["text", "image"] : ["text"],
    cost: {
      input: spec.price1mInput,
      output: spec.price1mOutput,
      cacheRead: spec.price1mCacheRead ?? 0,
      cacheWrite: spec.price1mCacheWrite ?? 0,
    },
    contextWindow: spec.contextLength ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: Math.min(spec.maxCompletionTokens ?? DEFAULT_MAX_TOKENS, DEFAULT_MAX_TOKENS),
    compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
  };
}

/**
 * Make these models callable through OpenRouter. Ones the provider already
 * declares - the built-in catalog and the curated entries - are left as
 * they are, since those were read by a person; the rest are added from
 * their registry description. Cheap when there is nothing new, which is
 * every turn after the first, so callers need not check first.
 */
export function registerOpenRouterModels(specs: RegistryModelSpec[]): void {
  const declared = new Map(curated().map((m) => [m.id, m]));
  let changed = false;
  for (const spec of specs) {
    const known = declared.get(spec.id);
    if (known) {
      // A declared entry that undersells itself: the registry says the
      // model takes images and the entry says text. Images are what a
      // person sends from a phone, so the entry is corrected rather than
      // the picture dropped; prices and reasoning stay as declared.
      if (spec.inputModalities.includes("image") && !known.input.includes("image") && !sees.has(spec.id)) {
        sees.set(spec.id, { ...known, input: ["text", "image"] });
        changed = true;
      }
      continue;
    }
    if (fromRegistry.has(spec.id)) continue;
    fromRegistry.set(spec.id, fromSpec(spec));
    changed = true;
  }
  if (changed) install();
}

/**
 * The context window a model is registered with, from its "openrouter/<id>"
 * specifier (a ":cheapest" variant shares its model's), or undefined for a
 * model this provider does not know.
 */
export function contextWindowOf(specifier: string): number | undefined {
  const id = baseModelId(specifier);
  return (sees.get(id) ?? curated().find((m) => m.id === id) ?? fromRegistry.get(id))?.contextWindow;
}

/**
 * Compaction that keeps a long conversation under `budget` tokens, whatever
 * window the model advertises. Flue compacts only near the end of the
 * window (1.3M tokens for GLM 5.3 Flash), and long before that a turn's
 * context takes so long to read that the provider's stream goes idle and
 * OpenRouter drops it ("Upstream idle timeout exceeded"): a
 * builder at 394k tokens failed every turn that way.
 */
export function compactionWithin(
  specifier: string,
  budget: number,
  keepRecentTokens: number,
): { reserveTokens: number; keepRecentTokens: number } | undefined {
  const window = contextWindowOf(specifier);
  if (!window || window <= budget) return undefined;
  return { reserveTokens: window - budget, keepRecentTokens };
}

// ---- the tool cap -------------------------------------------------------------

// How many tools a request may carry, by the model's vendor (the first part
// of its id). OpenAI's and Azure's endpoints refuse more than 128 with a
// 400, and OpenRouter falls back from one to the other, so a mate with a
// few plugins failed every turn on a GPT model. Mistral documents the same
// 128; Google's Vertex is reported at 128, so Gemini is held there too
// until measured; xAI documents 350. Anthropic and the rest publish no cap
// and get none here. Kept to vendors whose limit is known: a model whose
// vendor is not listed is sent everything.
const TOOL_LIMITS: Record<string, number> = {
  openai: 128,
  microsoft: 128,
  mistralai: 128,
  google: 128,
  "x-ai": 350,
};

/** The most tools a request to this model may carry, or undefined for no known cap. */
export function toolLimitOf(modelId: string): number | undefined {
  return TOOL_LIMITS[modelId.replace(/^openrouter\//, "").split("/")[0]];
}

// The name of the transcript section that tells the model what was left
// out. Sections render after the prompt's text, so the note ends the
// system prompt whether or not the API collapses later system messages.
const TOOLS_LEFT_OUT_SECTION = "casuro-tools-left-out";

/**
 * The tools a request may send when there are more than its model takes,
 * in a fixed order of priority so the same conversation sends the same list
 * each turn (a list that moves loses the provider's prompt cache): Flue's
 * built-in tools and the agent's own always; then plugin tools on a core
 * list (mate-tools.ts); then plugin tools this conversation already called;
 * then the rest as declared. The survivors keep their declared order.
 *
 * Since pi-ai 1.x a request declares its tools in the transcript's system
 * messages, not in a field beside them: the leading one carries the tools
 * the conversation started with, and later ones add and remove tools as
 * the set changes (the computer turning on, a plugin connecting). The tools
 * the provider is sent are those messages replayed in order
 * (`getCurrentTools`), so the cap counts those, and trims by taking the
 * left-out names out of every declaration that adds them. Removals stay as
 * they are; removing a tool that was never declared changes nothing.
 *
 * Returns the request unchanged when it fits, and otherwise names what was
 * left out, which the model is told in a section of the leading system
 * message.
 */
export function capTools(
  modelId: string,
  context: TranscriptContext,
): { context: TranscriptContext; dropped: { plugin: string; count: number }[] } {
  const limit = toolLimitOf(modelId);
  const tools = getCurrentTools(context.messages);
  if (limit === undefined || tools.length <= limit) return { context, dropped: [] };

  const called = new Set(
    context.messages.flatMap((message) =>
      message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : [])) : [],
    ),
  );
  const rank = (tool: Tool): number => {
    const kind = classifyTool(tool.name);
    if (kind.group !== "plugin") return 0;
    if (kind.core) return 1;
    return called.has(tool.name) ? 2 : 3;
  };
  const byPriority = tools.map((tool, index) => ({ tool, index, rank: rank(tool) })).sort((a, b) => a.rank - b.rank || a.index - b.index);
  const left = new Set(byPriority.slice(limit).map((entry) => entry.tool.name));

  const dropped = new Map<string, number>();
  for (const tool of tools) {
    if (!left.has(tool.name)) continue;
    const kind = classifyTool(tool.name);
    const plugin = kind.group === "plugin" ? kind.plugin : "built-in";
    dropped.set(plugin, (dropped.get(plugin) ?? 0) + 1);
  }
  const summary = [...dropped].map(([plugin, count]) => ({ plugin, count }));
  const note =
    `## Tools left out\n\nThis model takes at most ${limit} tools, so some were left out of this turn: ` +
    summary.map((d) => `${d.count} from ${d.plugin}`).join(", ") +
    ". If a task needs one of those, say that it is not available on this turn rather than guessing or claiming it was done.";

  // A copy for this request only: the agent's own transcript is not touched,
  // so the next turn is capped from the full set again.
  const messages: Message[] = context.messages.map((message) => {
    if (message.role !== "system" || !message.toolsAdded?.some((tool) => left.has(tool.name))) return message;
    const { toolsAdded, ...rest } = message;
    const kept = toolsAdded.filter((tool) => !left.has(tool.name));
    return kept.length > 0 ? { ...rest, toolsAdded: kept } : rest;
  });
  const lead = messages[0];
  if (lead?.role === "system") {
    messages[0] = { ...lead, sections: { ...lead.sections, [TOOLS_LEFT_OUT_SECTION]: note } };
  } else {
    messages.unshift({ role: "system", content: "", sections: { [TOOLS_LEFT_OUT_SECTION]: note }, timestamp: 0 });
  }
  // normalizeContext is the only way to make a TranscriptContext; with no
  // systemPrompt or tools beside the messages it passes them through as
  // they are.
  return { context: normalizeContext({ messages }), dropped: summary };
}

/**
 * The request with every tool's parameter schema made safe for any
 * provider (tool-schemas.ts): a `pattern` that uses lookaround is left out,
 * since some providers refuse a whole request over one. A tool declared in
 * several system messages is cleaned the same way in each, so the list the
 * provider is sent stays the same from turn to turn. Returns the request
 * unchanged when no schema needed it, and otherwise names what was dropped.
 */
export function portableTools(context: TranscriptContext): { context: TranscriptContext; dropped: { tool: string; at: string }[] } {
  const dropped: { tool: string; at: string }[] = [];
  let changed = false;
  // A copy for this request only, as the cap makes: the agent's own
  // transcript keeps the schemas its tools were declared with.
  const messages: Message[] = context.messages.map((message) => {
    if (message.role !== "system" || !message.toolsAdded) return message;
    let touched = false;
    const toolsAdded = message.toolsAdded.map((tool) => {
      const at: string[] = [];
      const parameters = portableSchema(tool.parameters, at);
      if (parameters === tool.parameters) return tool;
      touched = true;
      for (const where of at) dropped.push({ tool: tool.name, at: where });
      return { ...tool, parameters };
    });
    if (!touched) return message;
    changed = true;
    return { ...message, toolsAdded };
  });
  return changed ? { context: normalizeContext({ messages }), dropped } : { context, dropped };
}

// Tools already reported as cleaned, so a mate with one such tool logs it
// once and not on every request it makes.
const reportedSchemas = new Set<string>();

// The completions API with the cap and the schema clean-up applied to every
// request, the cap logged once per request it trims. Exported for
// tests/mate-tool-cap.test.mjs.
export function withToolCap(api: ProviderStreams): ProviderStreams {
  const capped = (model: Model<Api>, context: TranscriptContext) => {
    const { context: within, dropped } = capTools(model.id, context);
    if (dropped.length > 0) {
      console.log(
        `[tool-cap] ${model.id}: sent ${getCurrentTools(within.messages).length} of ${getCurrentTools(context.messages).length} tools; left out ` +
          dropped.map((d) => `${d.plugin} ${d.count}`).join(", "),
      );
    }
    const { context: next, dropped: patterns } = portableTools(within);
    for (const { tool, at } of patterns) {
      const key = `${tool} ${at}`;
      if (reportedSchemas.has(key)) continue;
      reportedSchemas.add(key);
      console.log(`[tool-schemas] ${tool}: left a lookaround pattern on "${at}" out of what models are sent`);
    }
    return next;
  };
  return {
    stream: (model, context, options) => api.stream(model, capped(model, context), options),
    streamSimple: (model, context, options) => api.streamSimple(model, capped(model, context), options),
  };
}

// Declared entries the registry corrected, by id (see above).
const sees = new Map<string, ProviderModel>();

/** Every model the openrouter provider is registered with, as registered. */
export function registeredModels(): ProviderModel[] {
  return withHostVariants([...curated().map((m) => sees.get(m.id) ?? m), ...fromRegistry.values()]);
}

function install(): void {
  setProvider(
    createProvider({
      id: base.id,
      name: base.name,
      baseUrl: base.baseUrl,
      auth: base.auth,
      api: withToolCap(openAICompletionsApi()),
      models: registeredModels(),
    })
  );
}

install();

function curated(): ProviderModel[] {
  const own = ownEntries();
  const ownIds = new Set(own.map((m) => m.id));
  return [
    // Pi's built-in table lets some models answer with 128k tokens, and
    // that figure goes out as max_tokens on every request: OpenRouter
    // reserves it against the key's remaining balance, so a key with
    // 100k tokens of credit left refuses every call. No turn here needs
    // more than the cap the registry entries already get.
    //
    // A model listed below as well is left out of the built-in table: a
    // lookup takes the first entry with the id, and ours is the measured
    // one (pi-ai 1.x lists all of them, as reasoning models).
    ...base
      .getModels()
      .filter((m) => !ownIds.has(m.id))
      .map((m) => leastThinking(overCompletions({ ...m, maxTokens: Math.min(m.maxTokens, DEFAULT_MAX_TOKENS) }))),
    ...own,
  ];
}

/**
 * A built-in entry sent over OpenRouter's chat completions, the one API this
 * provider registers. pi-ai 1.x lists OpenRouter's Claude models on its
 * Anthropic-compatible endpoint (api "anthropic-messages" at
 * openrouter.ai/api); sent through the completions API they hit
 * openrouter.ai/api/chat/completions and fail with a 404. They are sent the
 * way every OpenRouter model was before 1.x, over /api/v1/chat/completions,
 * which is also the only path openrouter-cost.ts reads OpenRouter's billed
 * cost from and the one the tool cap wraps. Their thinking levels are kept
 * as pi-ai lists them: it says which of them can turn thinking off.
 */
function overCompletions(model: ProviderModel): ProviderModel {
  if (model.api !== "anthropic-messages") return model;
  return {
    ...model,
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
  };
}

/**
 * "Off" for a model that cannot stop thinking: the least it can do.
 * Claude Sonnet 5.5, Opus 5.5 and Fable answer `reasoning: {effort: "none"}`
 * with a 400 that fails the whole turn, and every turn the router places
 * asks for thinking off. Leaving the flag out is no better: they then think
 * at their own default, which is high. So off is sent as the lowest effort
 * the model lists. One that lists none is left alone, and sent no flag.
 */
function leastThinking(model: ProviderModel): ProviderModel {
  if (!model.reasoning) return model;
  const map = model.thinkingLevelMap;
  if (map?.off !== null && !ALWAYS_THINKS.has(model.id)) return model;
  const least = map?.minimal ?? map?.low;
  return { ...model, thinkingLevelMap: { ...map, off: least ?? null } };
}

// The entries Casuro declares itself, each measured against OpenRouter.
function ownEntries(): ProviderModel[] {
  return [
      {
        // Thinks on every call; the lowest effort it takes is "low" (OpenRouter's /models, read 2026-12-29).
        id: "anthropic/claude-sonnet-5.6",
        name: "Anthropic: Claude Sonnet 5.6",
        api: "openai-completions",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openrouter",
        reasoning: true,
        thinkingLevelMap: { off: "low", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
        input: ["text", "image"],
        cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
        contextWindow: 1000000,
        maxTokens: 32768,
        compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
      },
      {
        id: "google/gemini-3.7-flash",
        name: "Google: Gemini 3.7 Flash",
        api: "openai-completions",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openrouter",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 0.75, output: 3.75, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1048576,
        maxTokens: 32768,
        compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
      },
      {
        id: "x-ai/grok-4.6",
        name: "xAI: Grok 4.6",
        api: "openai-completions",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openrouter",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 2, output: 6, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 500000,
        maxTokens: 32768,
        compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
      },
      {
        id: "qwen/qwen3.8-2.4t-a95b",
        name: "Qwen: Qwen 3.8 2.4T A95B",
        api: "openai-completions",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openrouter",
        reasoning: false,
        input: ["text"],
        cost: { input: 2, output: 6, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1048576,
        maxTokens: 32768,
        compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
      },
      {
        id: "meta/muse-spark-1.2",
        name: "Meta: Muse Spark 1.2",
        api: "openai-completions",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openrouter",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 1.25, output: 4.25, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1048576,
        maxTokens: 32768,
        compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
      },
      {
        id: "z-ai/glm-5.3-flash",
        name: "Z.AI: GLM 5.3 Flash",
        api: "openai-completions",
        baseUrl: "https://openrouter.ai/api/v1",
        provider: "openrouter",
        reasoning: false,
        input: ["text", "image"],
        // USD per 1M tokens, from the OpenRouter models API.
        cost: { input: 0.075, output: 0.25, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1310720,
        // Bound worst-case per-request cost; GLM 5.3 Flash supports more,
        // but evaluation turns never need it.
        maxTokens: 32768,
        compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
      },
  ];
}
