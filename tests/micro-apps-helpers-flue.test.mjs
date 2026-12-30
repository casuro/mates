import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

// Page builders on Flue's own runtime with a scripted model: two tasks of
// one step run side by side, each held to its files, and one that runs out
// of time comes back to the builder as an error while the other finishes.

const from = `${import.meta.dir}/../apps/agents/flue/src`;
const load = (name) => import(Bun.resolveSync(name, from));
const { useModel, useSandbox, useSubagent, useDelivery, init, instrument, observe } = await load("@flue/runtime");
await import("./node-sqlite.mjs");
const { start } = await load("@flue/runtime/node");
const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await load("@earendil-works/pi-ai/providers/faux");
const { PAGE_BUILDER, claimFiles, guardProject, pageBuilderPrompt, taskWatcher } = await import("../apps/agents/flue/src/app-helpers.ts");

const faux = fauxProvider({ provider: "faux" });
const files = new Map();
const cwd = "/home/user/app";
const at = (path) => (path.startsWith("/") ? path : `${cwd}/${path}`);
const project = {
  cwd,
  resolvePath: at,
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async (path) => files.get(at(path)) ?? Promise.reject(new Error("ENOENT")),
  readFileBuffer: async (path) => new TextEncoder().encode(files.get(at(path)) ?? ""),
  writeFile: async (path, content) => void files.set(at(path), content),
  stat: async () => ({ isFile: true, isDirectory: false, isSymbolicLink: false, size: 0, mtime: new Date() }),
  readdir: async () => [],
  exists: async (path) => files.has(at(path)),
  mkdir: async () => {},
  rm: async (path) => void files.delete(at(path)),
};

function LeadBuilder({ id }) {
  useModel(`faux/${faux.models[0].id}`);
  useSandbox({ createSandbox: async () => guardProject(project, id) });
  useSubagent({
    name: PAGE_BUILDER,
    description: "Builds a page",
    agent: function PageBuilder() {
      return pageBuilderPrompt(claimFiles(id, useDelivery().body, async () => null));
    },
  });
  return "You build apps.";
}

// The page builders' time is up when a test says so, not by the clock.
const TIME_MS = 7 * 60_000 + 1;
const limits = [];
const timeIsUp = () => limits.splice(0).forEach((end) => end());
const realTimeout = globalThis.setTimeout;
let clock;

let flue;
let stopWatching;
beforeAll(async () => {
  clock = spyOn(globalThis, "setTimeout").mockImplementation((end, ms, ...rest) => {
    if (ms === TIME_MS) limits.push(end);
    return realTimeout(end, ms, ...rest);
  });
  // A key of its own: another test file may have loaded the builder, which installs the real one.
  stopWatching = instrument({ ...taskWatcher({ timeMs: TIME_MS }), key: Symbol("test page builders") });
  flue = await start({ agents: [LeadBuilder], providers: [faux.provider] });
});
afterAll(async () => {
  await flue?.stop();
  await stopWatching?.();
  clock.mockRestore();
});

test("two pages are built at once, each on its own files; the one out of time comes back", async () => {
  const brief = (name) => `${name} page\nFILES:\n- src/app/${name}/\n\nBuild it.`;
  const seen = [];
  let late;
  const tooLate = new Promise((resolve) => (late = resolve));
  const unsubscribe = observe((event) => {
    if (["task_start", "task"].includes(event.type)) seen.push(event);
    // Orders is done, and stock is still at it: its time runs out, and only then does it answer.
    if (event.type === "task" && seen.filter((one) => one.type === "task").length === 1) {
      timeIsUp();
      realTimeout(late, 20);
    }
  });
  let leadSaw = "";
  let leadDone;
  const finished = new Promise((resolve) => (leadDone = resolve));
  const steps = { orders: 0, stock: 0 };
  // One script for every caller: who is asking is told by its first message.
  const answer = async (context) => {
    const text = JSON.stringify(context.messages);
    const asked = JSON.stringify(context.messages.find((message) => message.role === "user")?.content);
    const mine = ["orders", "stock"].find((name) => asked.includes(`${name} page`));
    if (!mine) {
      if (!text.includes("toolResult")) {
        return fauxAssistantMessage(
          ["orders", "stock"].map((name) => fauxToolCall("task", { agent: PAGE_BUILDER, description: `Build ${name}`, prompt: brief(name) })),
          { stopReason: "toolUse" },
        );
      }
      leadSaw = text;
      leadDone();
      return fauxAssistantMessage("All done.");
    }
    const step = steps[mine]++;
    if (mine === "stock") return tooLate.then(() => fauxAssistantMessage("Too late."));
    if (step === 0) {
      return fauxAssistantMessage(
        [
          fauxToolCall("write", { path: "src/app/orders/page.tsx", content: "orders" }),
          fauxToolCall("write", { path: "src/db/schema.ts", content: "mine now" }),
          fauxToolCall("bash", { command: "git commit -am mine" }),
        ],
        { stopReason: "toolUse" },
      );
    }
    expect(text).toContain("not one of your files");
    expect(text).toContain("only reads");
    return fauxAssistantMessage("Orders is built.");
  };
  faux.setResponses(Array.from({ length: 12 }, () => answer));
  await init(LeadBuilder, { id: "lead_1" }).dispatch("Build a shop");
  await finished;
  unsubscribe();

  expect([...files.keys()]).toEqual([`${cwd}/src/app/orders/page.tsx`]);
  expect(leadSaw).toContain("Orders is built.");
  expect(leadSaw).toContain("ran out of time");
  expect(leadSaw).toContain("finish the piece yourself");
  // Both had started before either ended.
  expect(seen.slice(0, 2).map((event) => event.type)).toEqual(["task_start", "task_start"]);
}, 15_000);

test("Stop ends the page builders with the reply, and nothing is written after it", async () => {
  files.clear();
  const ended = [];
  let started = 0;
  let calls = 0;
  let answer;
  const stopped = new Promise((resolve) => (answer = resolve));
  const unsubscribe = observe((event) => {
    if (event.type === "task_start") started++;
    if (event.type === "task") ended.push(event.isError);
  });
  const prompts = ["a", "b"].map((name) => `${name} page\nFILES:\n- src/app/${name}/\n\nBuild it.`);
  faux.setResponses(Array.from({ length: 12 }, () => async (context) => {
    calls++;
    const asked = JSON.stringify(context.messages.find((message) => message.role === "user")?.content);
    if (!asked.includes("FILES")) {
      return fauxAssistantMessage(prompts.map((prompt) => fauxToolCall("task", { agent: PAGE_BUILDER, prompt })), { stopReason: "toolUse" });
    }
    await stopped;
    const name = asked.includes("a page") ? "a" : "b";
    return fauxAssistantMessage([fauxToolCall("write", { path: `src/app/${name}/page.tsx`, content: "late" })], { stopReason: "toolUse" });
  }));
  const lead = init(LeadBuilder, { id: "lead_2" });
  await lead.dispatch("Build a shop");
  while (calls < 3) await new Promise((resolve) => setTimeout(resolve, 5));
  await lead.abort();
  // The page builders' answers come after the Stop, with a write each.
  answer();
  for (let i = 0; i < 1_000 && ended.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 100));
  unsubscribe();
  expect(started).toEqual(2);
  expect(ended).toEqual([true, true]);
  expect([...files.keys()]).toEqual([]);
  expect(calls).toEqual(3);
}, 15_000);
