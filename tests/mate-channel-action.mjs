import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";

// An action context over a channel test's world, for postForAgent and the
// other actions: each query and mutation it runs is its own execution of
// the world's ctx (normalizeId included), as on Convex. And the output
// check's model, stubbed at OpenRouter: every request recorded, each
// answered with the verdict given (or a status, for a failure).

export function actionCtx(ctx) {
  const run = async (fn, args) => {
    const [path, name] = (typeof fn === "string" ? fn : getFunctionName(fn)).split(":");
    const functions = await import(`../apps/web/convex/${path}.ts`);
    return functions[name]._handler(ctx(null), args);
  };
  return { runQuery: run, runMutation: run };
}

const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";

/** Stub the check: `verdict` is what the model answers ({ held, found }), or a function of the request body. */
export function stubCheck(verdict = { held: false }, { status, content } = {}) {
  const calls = [];
  const saved = globalThis.fetch;
  const savedKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "test-openrouter";
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) !== OPENROUTER) return saved(url, init);
    const body = JSON.parse(init.body);
    calls.push(body);
    if (status) return new Response("upstream down", { status });
    const answer = typeof verdict === "function" ? verdict(body) : verdict;
    return Response.json({
      id: `gen-${calls.length}`,
      choices: [{ message: { content: content ?? JSON.stringify(answer) } }],
      usage: { prompt_tokens: 300, completion_tokens: 12, total_tokens: 312, cost: 0.00005 },
    });
  };
  const restore = () => {
    globalThis.fetch = saved;
    if (savedKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedKey;
  };
  return { calls, restore };
}
