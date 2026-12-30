import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { ConvexError } from "../apps/agents/flue/node_modules/convex/dist/esm/values/index.js";
import { beat, finish, take, waiting } from "../apps/web/convex/mates/macCalls.ts";
import { backend } from "./micro-apps-db.mjs";

// Where a mate works in a turn (apps/agents/flue src/mac-computer.ts): on
// the Mac its owner wrote from while that Mac answers, else on E2B, and
// never the same step in both. The rows go through the real Convex
// functions in memory; the Mac and the E2B browser are stand-ins.

const runtimePath = Bun.resolveSync("@flue/runtime", `${import.meta.dir}/../apps/agents/flue/src`);
const real = { ...(await import(runtimePath)) };
const render = { initialData: undefined, delivery: { kind: "user", body: "hi" }, tools: [], starts: [] };
const state = new Map();
mock.module(runtimePath, () => ({
  ...real,
  useInitialData: () => render.initialData,
  useDelivery: () => render.delivery,
  usePersistentState: (key, initial) => {
    const now = () => (state.has(key) ? state.get(key) : initial);
    return [now(), (value) => void state.set(key, typeof value === "function" ? value(now()) : value)];
  },
  useModel: () => {},
  useAgentStart: (run) => void render.starts.push(run),
  useAgentFinish: () => {},
  useResponseStart: () => {},
  useResponseFinish: () => {},
  useDataWriter: () => () => {},
  useSandbox: () => {},
  useMcpConnection: () => {},
  useSkill: () => {},
  useTool: (tool) => void render.tools.push(tool),
  useSubagent: () => {},
}));

const glue = await import("../apps/agents/flue/src/glue.ts");
const observer = await import("../apps/agents/flue/src/observer.ts");
const { macComputer } = await import("../apps/agents/flue/src/mac-computer.ts");
const { Mate, prepareMateTurn } = await import("../apps/agents/flue/src/agents/mate.ts");

// The clock runs as fast as the work between its ticks allows; one tick is a millisecond.
let clockOn = false;
function fastClock() {
  jest.useFakeTimers();
  clockOn = true;
  // It stops at the 5 s a test may take, so what never comes still fails.
  const end = Date.now() + 5_000;
  const tick = () => { if (clockOn && Date.now() < end) { jest.advanceTimersByTime(1); setImmediate(tick); } };
  setImmediate(tick);
}
function realClock() {
  clockOn = false;
  jest.useRealTimers();
}
afterEach(realClock);

let w, mateId, seed, reply;
const spies = [];
const realSecret = process.env.FLUE_AGENT_SECRET;
beforeAll(() => {
  process.env.FLUE_AGENT_SECRET = "glue";
  const run = (kind) => async (fn, args) => {
    const name = getFunctionName(fn);
    if (name === "mates/index:getForAgent" || name === "mates.index:getForAgent") return seed;
    if (!name.includes("macCalls")) return null;
    return await w.ctx[kind](fn, args);
  };
  spies.push(
    spyOn(glue, "convexClient").mockImplementation(() => ({ query: run("runQuery"), mutation: run("runMutation"), action: async () => null })),
    spyOn(glue, "glueSecret").mockReturnValue("glue"),
    spyOn(observer, "liveReply").mockImplementation(() => reply),
    spyOn(console, "log").mockImplementation(() => {}),
  );
});
afterAll(() => {
  mock.module(runtimePath, () => real); // for the test files after this one
  for (const spy of spies) spy.mockRestore();
  if (realSecret === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = realSecret;
});
beforeEach(() => {
  fastClock();
  state.clear();
  reply = undefined;
  w = backend();
  const org = w.add("organizations", { name: "Acme" });
  const user = w.add("users", { clerkId: "owner", email: "o@acme.test" });
  w.add("memberships", { orgId: org._id, userId: user._id, status: "active" });
  mateId = w.add("mates", { organizationId: org._id, ownerId: user._id, name: "Jack", instructions: "" })._id;
  w.signIn("owner");
  seed = {
    mateId, name: "Jack", instructions: "", model: "anthropic/claude-sonnet-4.6", thinkingLevel: "low", timezone: "UTC",
    owner: { name: "Noor", email: "n@acme.test" }, workspace: { key: "org:noor", sandboxId: null },
  };
});

const TIMES = { take: 60, silent: 80, poll: 5, takenPoll: 8 };
const PAGE = "page: Inbox · https://a.test/ · scroll 0/0\nr1 button \"Send\"";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The running app: takes what is there and does `work(op, args)`; `null` from it is a Mac that went away with the call. */
function mac(work) {
  const did = [];
  let on = true;
  const loop = (async () => {
    while (on) {
      for (const { id, op, args, status } of await w.call(waiting, { macId: "mac1" })) {
        if (status !== "waiting" || !(await w.call(take, { id, macId: "mac1" }))) continue;
        did.push(op);
        const result = await work(op, JSON.parse(args), id);
        if (result === null) return;
        await w.call(finish, { id, ok: !(result instanceof Error), result: result instanceof Error ? result.message : result });
      }
      await sleep(3);
    }
  })();
  return { did, quit: () => ((on = false), loop) };
}

/** A turn whose message came from `from` (null: not from a Mac), with an E2B browser that notes what it did. */
function turn(from = "mac1", page = "cloud") {
  let where = { mac: from, page };
  const cloud = [];
  const computer = macComputer(mateId, from !== null, (change) => (where = change(where)), TIMES);
  const step = (op, args = {}, signal) => computer.browse(op, args, signal, async () => (cloud.push(op), PAGE));
  return { step, cloud, computer, where: () => where };
}

test("taken in time, the Mac does it all and E2B is never touched", async () => {
  const app = mac((op) => (op === "list_files" ? "a.md (3 bytes)" : `the Mac did ${op}`));
  const t = turn();
  // Its page was on E2B until now, so the first one here says which browser it is.
  expect(await t.step("open", { url: "https://a.test" })).toStartWith("the Mac did open\nThis is your browser on your owner's Mac");
  expect(await t.step("click", { ref: "e12" })).toBe("the Mac did click");
  expect(await t.computer.file("list_files", {})).toBe("a.md (3 bytes)");
  await app.quit();
  expect(app.did).toEqual(["open", "click", "list_files"]);
  expect(t.cloud).toEqual([]);
  expect(t.where()).toEqual({ mac: "mac1", page: "mac" });
  expect(w.rows("mateMacCalls")).toEqual([]);
});

test("steps asked for at once wait their turn, however slow the first is", async () => {
  const app = mac(async (op, _args, id) => {
    for (let i = 0; i < 4; i++) await sleep(30), await w.call(beat, { id });
    return op;
  });
  const t = turn("mac1", "mac");
  expect(await Promise.all([t.step("open", { url: "a.test" }), t.step("tabs")])).toEqual(["open", "tabs"]);
  await app.quit();
  expect(t.cloud).toEqual([]);
});

test("an error on the Mac is the tool's error, and the turn stays there", async () => {
  const app = mac(() => new Error("There is no e9 on this page."));
  const t = turn("mac1", "mac");
  await expect(t.step("click", { ref: "e9" })).rejects.toThrow("There is no e9 on this page.");
  await app.quit();
  expect(t.where().mac).toBe("mac1");
});

test("not taken, it goes to E2B with one line that says so, and stays there for the turn", async () => {
  const t = turn();
  const [head, note, ...rest] = (await t.step("open", { url: "https://a.test" })).split("\n");
  expect(head).toBe(PAGE.split("\n")[0]);
  expect(note).toContain("does not answer");
  expect(note).toContain("its own logins and files");
  expect(note).toContain("ask here in the chat again");
  expect(rest.join("\n")).toBe('r1 button "Send"');
  expect(w.rows("mateMacCalls")).toEqual([]);
  // The Mac is back, and is left alone.
  const app = mac(() => "the Mac");
  expect(await t.step("click", { ref: "r1" })).toBe(PAGE);
  expect(await t.computer.file("read_file", { name: "a.md" })).toContain("nothing was done");
  await app.quit();
  expect(app.did).toEqual([]);
  expect(t.cloud).toEqual(["open", "click"]);
});

test("a click for the Mac's page that no Mac took is not made on E2B's page", async () => {
  const t = turn("mac1", "mac");
  const said = await t.step("click", { ref: "r1" });
  expect(said).toContain("does not answer");
  expect(said).toContain("Nothing was done");
  expect(t.cloud).toEqual([]);
  expect(await t.step("open", { url: "a.test" })).toBe(PAGE);
});

test("taken just as it is given up on, it is the Mac's and is done once", async () => {
  const client = glue.convexClient();
  let app;
  const spy = spyOn(glue, "convexClient").mockImplementation(() => ({
    ...client,
    // The app takes it between the last look and the giving up.
    mutation: async (fn, args) => {
      if (args.ifWaiting && !app) {
        app = mac(() => "the Mac did it");
        while (!app.did.length) await sleep(1);
      }
      return await client.mutation(fn, args);
    },
  }));
  try {
    const t = turn("mac1", "mac");
    expect(await t.step("click", { ref: "e1" })).toBe("the Mac did it");
    await app.quit();
    expect(app.did).toEqual(["click"]);
    expect(t.cloud).toEqual([]);
  } finally {
    spy.mockImplementation(() => client);
  }
});

test("a click for E2B's page is not made on the Mac, and nothing is claimed of the Mac", async () => {
  const t = turn();
  const said = await t.step("click", { ref: "r1" });
  expect(said).toContain("that page is on your cloud computer");
  expect(said).not.toContain("does not answer");
  expect(w.rows("mateMacCalls")).toEqual([]);
  expect(t.cloud).toEqual([]);
});

test("an open that failed on the Mac leaves the line for the page that comes after it", async () => {
  const app = mac((op) => (op === "open" ? new Error("No such site.") : "head"));
  const t = turn();
  await expect(t.step("open", { url: "a.test" })).rejects.toThrow("No such site.");
  expect(await t.step("snapshot")).toContain("not the page on your cloud computer");
  expect(await t.step("snapshot")).toBe("head");
  await app.quit();
});

test("a call Convex refused was never the Mac's: nothing was done, and that is what is said", async () => {
  const client = glue.convexClient();
  const spy = spyOn(glue, "convexClient").mockImplementation(() => ({ ...client, mutation: async () => Promise.reject(new ConvexError("Mate not found")) }));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const said = await turn("mac1", "mac").step("click", { ref: "e1" });
    expect(said).toContain("Nothing was done");
    expect(said).not.toContain("not known");
  } finally {
    spy.mockImplementation(() => client);
    warn.mockRestore();
  }
});

test("a call ended from the other side is over at once", async () => {
  const app = mac(async (_op, _args, id) => {
    await w.ctx.db.patch(id, { status: "ended" });
    return null;
  });
  const t = turn("mac1", "mac");
  const began = Date.now();
  expect(await t.step("click", { ref: "e1" })).toContain("not known whether it was done");
  expect(Date.now() - began).toBeLessThan(TIMES.silent);
  await app.quit();
});

test("a Mac gone in the middle of a click: not repeated, and the mate is told it is not known", async () => {
  const app = mac(() => null);
  const t = turn("mac1", "mac");
  const said = await t.step("click", { ref: "e1" });
  await app.quit();
  expect(said).toContain("not known whether it was done");
  expect(said).toContain("cloud computer");
  expect(t.cloud).toEqual([]);
  expect(t.where()).toEqual({ mac: null, page: "cloud" });
  expect(w.rows("mateMacCalls")).toMatchObject([{ status: "ended" }]);
});

test("a Mac gone in the middle of a write says the same; in the middle of a read, E2B does it", async () => {
  const writer = mac(() => null);
  expect(await turn().computer.file("write_file", { name: "a.md", text: "x" })).toContain("not known whether it was done");
  await writer.quit();
  const app = mac(() => null);
  const t = turn("mac1", "mac");
  expect(await t.step("snapshot")).toContain("does not answer");
  await app.quit();
  expect(t.cloud).toEqual(["snapshot"]);
});

test("when it is not known whether the call was written, a click is not repeated either", async () => {
  const client = glue.convexClient();
  const spy = spyOn(glue, "convexClient").mockImplementation(() => ({ ...client, mutation: async () => Promise.reject(new Error("fetch failed")) }));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const t = turn("mac1", "mac");
    expect(await t.step("type", { ref: "e1", text: "hi", submit: true })).toContain("not known whether it was done");
    expect(t.cloud).toEqual([]);
  } finally {
    spy.mockImplementation(() => client);
    warn.mockRestore();
  }
});

test("a stop ends the open call at once, and nothing goes to E2B", async () => {
  let taken;
  const app = mac(async (_op, _args, id) => {
    taken = id;
    while (await w.call(beat, { id })) await sleep(3);
    return null;
  });
  const t = turn();
  const stop = new AbortController();
  const step = t.step("open", { url: "a.test" }, stop.signal);
  while (!taken) await sleep(2);
  stop.abort();
  await expect(step).rejects.toThrow();
  await app.quit();
  expect(t.cloud).toEqual([]);
  expect(w.rows("mateMacCalls")).toEqual([]);
});

test("no Mac in the message: E2B, exactly as before", async () => {
  const app = mac(() => "the Mac");
  const t = turn(null);
  expect(await t.step("click", { ref: "r1" })).toBe(PAGE);
  await app.quit();
  expect(app.did).toEqual([]);
  expect(t.cloud).toEqual(["click"]);
});

test("a message from elsewhere after a turn on the Mac: the first E2B page says that it is another one", async () => {
  const t = turn(null, "mac");
  expect(await t.step("open", { url: "a.test" })).toContain("another browser");
  expect(await t.step("snapshot")).toBe(PAGE);
});

test("no picture leaves the Mac, and E2B is not woken for one", async () => {
  const t = turn("mac1", "mac");
  await expect(t.step("screenshot")).rejects.toThrow("no picture of it can be sent");
  expect(t.cloud).toEqual([]);
});

// ---- the turn, through the agent itself ----

const FILES = ["list_files", "read_file", "write_file"];
const message = (body) => ({ kind: "user", body });
function renderMate(delivery) {
  Object.assign(render, { initialData: seed, delivery, tools: [], starts: [] });
  const prompt = Mate({ id: mateId });
  return { prompt, names: render.tools.map((t) => t.name), tool: (name) => render.tools.find((t) => t.name === name), starts: [...render.starts] };
}
async function arrives(body, from) {
  await prepareMateTurn(mateId, message(body), { kind: "user", body, ...(from ? { mac: { id: from } } : {}) });
  for (const run of renderMate(message(body)).starts) await run({ append: () => {}, log: { warn: () => {}, info: () => {} } });
  return renderMate(message(body));
}

test("the file tools are there in a turn from the Mac only, and the prompt is one text either way", async () => {
  const web = await arrives("from the web");
  expect(web.names.filter((n) => FILES.includes(n))).toEqual([]);
  const app = await arrives("from the app", "mac1");
  expect(app.names.filter((n) => FILES.includes(n))).toEqual(FILES);
  expect(app.prompt).toBe(web.prompt);
  // On the Mac the app asks for a yes, so the mate is told not to as well.
  expect(app.prompt).toContain("While you have the list_files tool you work on Noor's Mac");
  expect(app.prompt).toContain("do not ask or announce it in the chat first");
  // Only the three are more; every other tool reads the same.
  expect(app.names.filter((n) => !FILES.includes(n))).toEqual(web.names);
  expect(app.tool("computer_on").description).toBe(web.tool("computer_on").description);
  const after = await arrives("from the web again");
  expect(after.names).toEqual(web.names);
});

test("given up on lasts through a restart and a message that joins, and ends with the next message", async () => {
  await arrives("book it", "mac1");
  // What giving up writes; a restarted process has only this.
  state.set("macComputer", { mac: null, page: "cloud" });
  expect(renderMate(message("book it")).names).not.toContain("list_files");
  reply = { submissionId: "s1", lastToolCallId: "c1" };
  expect((await arrives("and quickly", "mac1")).names).not.toContain("list_files");
  reply = undefined;
  expect((await arrives("next", "mac1")).names).toContain("list_files");
  // Nor does one from the web that joins take a running turn off the Mac.
  reply = { submissionId: "s2", lastToolCallId: "c2" };
  expect((await arrives("from the web")).names).toContain("list_files");
});

test("a turn that reads other people's Slack loses the Mac's files too", async () => {
  await arrives("look", "mac1");
  state.set("readSharedSlack", true);
  const names = renderMate(message("look")).names;
  expect(names.filter((n) => FILES.includes(n) || n.startsWith("browser_"))).toEqual([]);
});

test("the id is taken only from the message that starts the turn", async () => {
  await prepareMateTurn(mateId, message("one"), { body: "one", mac: { id: "mac1" } });
  // Another message starts first.
  for (const run of renderMate(message("two")).starts) await run({ append: () => {}, log: { warn: () => {} } });
  expect(state.get("macComputer")).toMatchObject({ mac: null });
  for (const bad of [{}, "mac1", { id: 7 }, { id: "" }, { id: "x".repeat(101) }, null]) {
    await prepareMateTurn(mateId, message("three"), { body: "three", mac: bad });
    for (const run of renderMate(message("three")).starts) await run({ append: () => {}, log: { warn: () => {} } });
    expect(state.get("macComputer")).toMatchObject({ mac: null });
  }
});

test("on the phone, asking is the go-ahead only when the PIN was given; without one the usual approval holds and nothing says it was checked", async () => {
  const told = async (mark) => {
    const { prompt } = await arrives(`${mark} Send Vera the contract`);
    return prompt.slice(prompt.indexOf("## How to work"), prompt.indexOf("## Routines"));
  };
  const ASKS = "Ask before anything hard to undo";
  const checked = await told("[Phone, PIN checked]");
  expect(checked).toContain("PIN checked. What they ask for on this call is the go-ahead");
  expect(checked).not.toContain(ASKS);
  const none = await told("[Phone]");
  expect(none).toContain("on the phone with you right now");
  expect(none).toContain("no PIN was asked for");
  expect(none).not.toContain("verified phone, PIN checked");
  expect(none).toContain(ASKS);
});
