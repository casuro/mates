import { expect, test } from "bun:test";
import { runsUnderHeaders } from "../apps/web/src/lib/run-headers.ts";

// A reply that launched sub-agents, as the transcript projection hands it
// over, tidied for a chat that heads every message (apps/web/src/lib/run-headers.ts).

const badge = (agent, working) => ({ type: "data-agent", data: { agent, ...(working ? { working } : {}) } });
const run = { type: "data-run", data: { taskCallIds: ["t1"], leadCallIds: [], running: false } };
const text = (t) => ({ type: "text", text: t });
const user = { id: "u1", role: "user", content: [text("do it")] };

test("an empty header, the run and the answer become one message under one header", () => {
  const list = [
    user,
    { id: "m1-0", role: "assistant", content: [badge("builder")] },
    { id: "m1-run", role: "assistant", content: [run] },
    { id: "m1-1", role: "assistant", content: [badge("builder", true), text("Done.")] },
  ];
  expect(runsUnderHeaders(list, "builder")).toEqual([
    user,
    { id: "m1-0", role: "assistant", content: [badge("builder", true), run, text("Done.")] },
  ]);
});

test("a header that said something keeps its run, and the answer keeps its own header", () => {
  const list = [
    { id: "m1-0", role: "assistant", content: [badge("builder"), text("Two threads to run.")] },
    { id: "m1-run", role: "assistant", content: [run] },
    { id: "m1-1", role: "assistant", content: [badge("builder"), text("Done.")] },
  ];
  expect(runsUnderHeaders(list, "builder")).toEqual([
    { id: "m1-0", role: "assistant", content: [badge("builder"), text("Two threads to run."), run] },
    { id: "m1-1", role: "assistant", content: [badge("builder"), text("Done.")] },
  ]);
});

test("a sub-agent's card, a person's message and a run with no header before it are left alone", () => {
  const list = [
    { id: "m1-run", role: "assistant", content: [run] },
    { id: "m1-t1", role: "assistant", content: [badge("helper"), text("report")] },
    user,
    { id: "m2-0", role: "assistant", content: [badge("builder"), text("Hi.")] },
  ];
  expect(runsUnderHeaders(list, "builder")).toEqual(list);
});

test("where the lead's work is hidden, a header with only work under it counts as empty", () => {
  const work = { type: "tool-call", toolCallId: "c1", toolName: "bash", args: {} };
  const list = [
    { id: "m1-0", role: "assistant", content: [badge("builder"), work] },
    { id: "m1-run", role: "assistant", content: [run] },
    { id: "m1-1", role: "assistant", content: [badge("builder"), text("Done.")] },
  ];
  // Shown: the work is something to read, so the answer keeps its header.
  expect(runsUnderHeaders(list, "builder")).toHaveLength(2);
  // Hidden: one message, the work still in its place for when it is shown.
  expect(runsUnderHeaders(list, "builder", true)).toEqual([
    { id: "m1-0", role: "assistant", content: [badge("builder"), work, run, text("Done.")] },
  ]);
});
