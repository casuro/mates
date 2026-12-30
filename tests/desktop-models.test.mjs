import { expect, test } from "bun:test";
import { createModels } from "../apps/desktop/electron/models.cjs";
import { updating } from "../apps/desktop/electron/agents/find.cjs";

const list = [{ id: "a", name: "A", default: true, efforts: [{ id: "low", name: "Low" }] }];
function make(answer) {
  const tool = { copy: "1", asked: 0, answer };
  const agents = { claude: { installed: async () => tool.copy, models: async (signal) => { tool.asked++; return tool.answer(signal); } } };
  let news = 0;
  return { tool, models: createModels({ agents, on: () => news++, limit: 30 }), news: () => news };
}
const quiet = async (act) => { const log = console.error; console.error = () => {}; try { return await act(); } finally { console.error = log; } };

test("a list is read once, and again only for another copy of the tool", async () => {
  const { tool, models, news } = make(async () => ({ models: list, version: "1" }));
  expect(models.state()).toEqual({ claude: { models: [] } });
  await Promise.all([models.refresh(), models.look()]);
  expect([tool.asked, news()]).toEqual([1, 1]);
  await models.look();
  expect(tool.asked).toBe(1);
  tool.copy = "2"; tool.answer = async () => ({ models: list, version: "2" });
  await models.look();
  expect([models.state().claude.version, tool.asked, news()]).toEqual(["2", 2, 2]);
  tool.copy = null; await models.look();
  expect(models.state()).toEqual({ claude: { models: [] } });
});

test("a tool that does not answer changes nothing, and a turn goes on as it was saved", () => quiet(async () => {
  const { tool, models } = make((signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("Late.")))));
  expect(await models.turn("claude", { model: "x", effort: "max" })).toEqual({ model: "x", effort: "max" });
  tool.answer = async () => ({ models: list });
  expect(await models.turn("claude", { model: "x", effort: "max" })).toEqual({ model: "a" });
  tool.answer = async () => { throw new Error("No."); };
  await models.refresh();
  expect(models.state().claude.models.length).toBe(1);
}));

test("one too old to list anything is started without a word of it", async () => {
  const { models } = make(async () => ({ models: [] }));
  expect(await models.turn("claude", { model: "x", effort: "max", fast: true })).toEqual({});
});

test("the command that updates a tool is that of how it was installed", () => {
  const of = (bin) => updating(bin, { npm: "@openai/codex", own: "codex update" });
  expect(of("/opt/homebrew/Caskroom/codex/1.0/codex")).toBe("brew upgrade --cask codex");
  expect(of("/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js")).toBe("npm install -g @openai/codex@latest");
  expect(of("/home/x/.bun/install/global/node_modules/@openai/codex/bin/codex.js")).toBe("bun add -g @openai/codex@latest");
  expect(of("/home/x/.local/share/codex/codex")).toBe("codex update");
});
