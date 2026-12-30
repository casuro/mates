import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";

// The real app builder on Flue's own runtime, while someone's Mac is
// building the same app: the
// message is refused in words before a model or a sandbox is asked for.

process.env.E2B_API_KEY = "e2b-test";
delete process.env.BOAT_API_KEY;
delete process.env.SANDBOX_PROVIDER;
process.env.E2B_APP_TEMPLATE = "casuro-app-test";
const from = `${import.meta.dir}/../apps/agents/flue/src`;
const load = (name) => import(Bun.resolveSync(name, from));
const { init } = await load("@flue/runtime");
await import("./node-sqlite.mjs");
const { start } = await load("@flue/runtime/node");
const { fauxProvider, fauxAssistantMessage } = await load("@earendil-works/pi-ai/providers/faux");
const { Sandbox: E2B } = await load("e2b");
const glue = await import("../apps/agents/flue/src/glue.ts");
await import("../apps/agents/flue/src/app-turns.ts");
const { MicroAppBuilder, MICRO_APP_BUILDER_FALLBACK_MODEL } = await import("../apps/agents/flue/src/agents/micro-app-builder.ts");

// The model the builder falls back to, or its reply would fail for the want of one.
const faux = fauxProvider({ provider: "openrouter", models: [{ id: MICRO_APP_BUILDER_FALLBACK_MODEL }] });
const reports = [];
const calls = [];
let flue, spies, made;

beforeAll(async () => {
  const answer = async (fn, args) => {
    const name = getFunctionName(fn);
    calls.push(name);
    if (name === "microApps/builder:claimTurn") return { ok: false, by: "Lena's Mac", until: 1 };
    if (name === "microApps/forMates:turnEnded") reports.push(args);
    return null;
  };
  made = spyOn(E2B, "create").mockImplementation(async () => {
    throw new Error("no sandbox may be made");
  });
  spies = [
    made,
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(glue, "glueSecret").mockReturnValue("glue"),
    spyOn(glue, "convexClient").mockReturnValue({ mutation: answer, query: answer, action: answer }),
  ];
  faux.setResponses([fauxAssistantMessage("I should not have been asked.")]);
  flue = await start({ agents: [MicroAppBuilder], providers: [faux.provider] });
});
afterAll(async () => {
  await flue?.stop();
  for (const spy of spies ?? []) spy.mockRestore();
});

test("a message to an app that is being built on a Mac ends with who is on it", async () => {
  await init(MicroAppBuilder, { id: "session_held" }).dispatch("Make the button red");
  for (let i = 0; i < 200 && reports.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({ sessionId: "session_held", outcome: "failed" });
  expect(reports[0].said).toContain("Lena's Mac is working on this app.");
  expect(made).not.toHaveBeenCalled();
  // It never had the turn, so it gives none up.
  expect(calls).not.toContain("microApps/builder:releaseTurn");
});
