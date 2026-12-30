import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";

// The builder's half of a mate's apps, on Flue's own
// runtime with a scripted model: every message to the builder is reported
// once, by its own id, with what the builder said; a look at the preview
// hands the work on to the message it sends; a failure is reported too.

const from = `${import.meta.dir}/../apps/agents/flue/src`;
const load = (name) => import(Bun.resolveSync(name, from));
const { useAgentFinish, useDispatchMessage, useModel, useDelivery, init } = await load("@flue/runtime");
await import("./node-sqlite.mjs");
const { start } = await load("@flue/runtime/node");
const { fauxProvider, fauxAssistantMessage } = await load("@earendil-works/pi-ai/providers/faux");
const glue = await import("../apps/agents/flue/src/glue.ts");
const { BUILDER, builderContinues } = await import("../apps/agents/flue/src/app-turns.ts");
const { MicroAppBuilder: RealBuilder } = await import("../apps/agents/flue/src/agents/micro-app-builder.ts");

const reports = [];
const faux = fauxProvider({ provider: "faux" });
let flue;
let spies;

// Stands in for the builder under the same name: it looks at its work once
// when it is asked to.
function MicroAppBuilder({ id }) {
  useModel(`faux/${faux.models[0].id}`);
  const delivery = useDelivery();
  const dispatchMessage = useDispatchMessage();
  useAgentFinish(async () => {
    if (delivery.kind !== "user" || !delivery.body.includes("then look")) return;
    const receipt = await dispatchMessage({ kind: "user", body: "The pictures you asked for." });
    builderContinues(id, receipt.submissionId);
  });
  return "You build apps.";
}

beforeAll(async () => {
  spies = [
    spyOn(glue, "glueSecret").mockReturnValue("glue"),
    spyOn(glue, "convexClient").mockReturnValue({ mutation: async (_fn, args) => void reports.push(args), query: async () => null }),
  ];
  flue = await start({ agents: [MicroAppBuilder], providers: [faux.provider] });
});
afterAll(async () => {
  await flue?.stop();
  for (const spy of spies ?? []) spy.mockRestore();
});
beforeEach(() => void (reports.length = 0));

async function until(count) {
  for (let i = 0; i < 200 && reports.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return reports;
}

test("the watcher listens for the name Flue gives the real builder", () => {
  expect(RealBuilder.agentName ?? RealBuilder.name).toBe(BUILDER);
});

test("a finished reply is reported once, by the message's id, with its last words", async () => {
  faux.setResponses([fauxAssistantMessage("Added the waitlist.")]);
  const { submissionId } = await init(MicroAppBuilder, { id: "session_1" }).dispatch("Build a waitlist");
  await until(1);
  expect(reports).toEqual([{ secret: "glue", sessionId: "session_1", submissionId, outcome: "completed", said: "Added the waitlist." }]);
});

test("a look at the preview hands the work to the message that carries the pictures", async () => {
  faux.setResponses([fauxAssistantMessage("Built. Looking at it."), fauxAssistantMessage("It is ready.")]);
  const { submissionId } = await init(MicroAppBuilder, { id: "session_2" }).dispatch("Build it, then look");
  await until(2);
  // Whether the pictures joined the reply or started one, the ask's own
  // message hands over to them and they end the work.
  const ask = reports.find((r) => r.submissionId === submissionId);
  const look = reports.find((r) => r.submissionId !== submissionId);
  expect(ask.continuesAs).toBe(look.submissionId);
  expect(look).toMatchObject({ outcome: "completed", said: "It is ready." });
  expect(look.continuesAs).toBeUndefined();
});

test("a reply that failed says so", async () => {
  faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "402 out of credits" })]);
  await init(MicroAppBuilder, { id: "session_3" }).dispatch("Build it");
  await until(1);
  expect(reports[0]).toMatchObject({ sessionId: "session_3", outcome: "failed" });
  expect(reports[0].said).not.toBe("");
});
