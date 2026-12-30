import { expect, test } from "bun:test";
import { OUTSIDE_KINDS } from "../apps/web/convex/lib/outsideKinds.ts";
import { CONNECT_KINDS, DOTS_PROGRESS, dotsProgress, serverUrlOf } from "../apps/web/src/lib/outside-connect.ts";
import { sentLabel } from "../apps/web/src/lib/project-board.ts";
import { stateLine } from "../apps/web/src/lib/board-view.ts";

// The steps of the Connect dialog (Settings > Agents), per kind:
// whatever the server needs is asked for, and whatever the agent needs is
// there to copy.

const given = { url: "https://casuro.test/mcp/agents", token: "coa_secret" };
const kinds = Object.entries(CONNECT_KINDS);
// The kinds that are given a code; Dots signs in instead.
const coded = kinds.filter(([, { again }]) => again);
const copied = (steps) => steps.map((step) => step.copy?.value ?? "").join("\n");

test("every kind has its steps, and asks for an address and a key only when it is woken at one", () => {
  expect(Object.keys(CONNECT_KINDS).sort()).toEqual(Object.keys(OUTSIDE_KINDS).sort());
  for (const [kind, { before }] of kinds) {
    const fields = before.flatMap((step) => (step.field ? [step.field.name] : [])).sort();
    expect(fields).toEqual(kind === "grok_bot" ? ["name", "webhookKey", "webhookUrl"] : ["name"]);
  }
});

test("the code is only in the second half, which has the agent make its first call", () => {
  for (const [, { before, after, again }] of coded) {
    expect(JSON.stringify(before)).not.toContain(given.token);
    expect(copied(after(given))).toContain(given.url);
    for (const steps of [after(given), again(given)]) {
      expect(copied(steps)).toContain(given.token);
      expect(copied(steps)).toContain("call read_task and tell me");
    }
  }
});

test("every agent is told all three tools", () => {
  for (const [, { before, after }] of kinds) {
    const told = copied([...before, ...after(given)]);
    for (const tool of ["read_task", "claim_task", "finish_task"]) expect(told).toContain(tool);
  }
});

test("the first call is the last step, so Connected means nothing is left to do", () => {
  for (const [, { after, again }] of coded) {
    for (const steps of [after(given), again(given)]) expect(steps.at(-1).copy.value).toContain("call read_task and tell me");
  }
  const steps = CONNECT_KINDS.muse.after(given);
  const allow = steps.findIndex((step) => step.text.includes("Always allow"));
  const schedule = steps.findIndex((step) => step.copy?.value.startsWith("Every hour"));
  expect(allow).toBeGreaterThan(-1);
  expect(schedule).toBeGreaterThan(allow);
});

test("bold marks are paired", () => {
  for (const [, { before, after, again }] of kinds) {
    for (const { text } of [...before, ...after(given), ...(again?.(given) ?? [])]) expect(text.split("**").length % 2).toBe(1);
  }
});

test("a job Muse has not taken says it is waited for, in the chat and on a card", () => {
  expect(["grok_bot", "muse", "dots", null].map(sentLabel)).toEqual(["Sent", "Waiting for Muse", "Sent", "Sent"]);
  const card = (agentKind) => ({ work: { state: "sent" }, assignee: { kind: "outside", id: "a", name: "Helper", agentKind } });
  expect(stateLine(card("muse")).label).toBe("Waiting for Muse");
  expect(stateLine(card("grok_bot")).label).toBe("Sent");
});

test("Dots is given its address and what to watch for, and no code anywhere", () => {
  const { before, after, again } = CONNECT_KINDS.dots;
  expect(again).toBeUndefined();
  expect(JSON.stringify([...before, ...after(given)])).not.toContain(given.token);
  expect(copied(after(given))).toContain(given.url);
  expect(after(given).at(-1).copy.value).toContain("task.waiting");
});

test("Dots is told to untick OIDC right after picking OAuth, before the plugin is made", () => {
  const texts = CONNECT_KINDS.dots.after(given).map((step) => step.text);
  const oauth = texts.findIndex((text) => text.includes("**OAuth**"));
  expect(texts[oauth + 1]).toContain("untick **OIDC enabled**");
  expect(texts[oauth + 2]).toStartWith("Create it");
});

test("the message for the dot calls Mates what the steps name it", () => {
  const steps = CONNECT_KINDS.dots.after(given);
  const name = steps.find((step) => step.copy?.label === "name").copy.value;
  expect(steps.at(-1).copy.value).toStartWith(`Watch ${name} for `);
});

test("each kind calls its own door, on the configured address or this page's", () => {
  const page = "https://mates.test";
  expect(serverUrlOf("grok_bot", undefined, page)).toBe("https://mates.test/mcp/agents");
  expect(serverUrlOf("muse", "https://out.test/mcp/agents", page)).toBe("https://out.test/mcp/agents");
  expect(serverUrlOf("dots", undefined, page)).toBe("https://mates.test/mcp/dots");
  expect(serverUrlOf("dots", "https://out.test/mcp/agents", page)).toBe("https://out.test/mcp/dots");
});

test("a Dots waits for the sign-in, then for the watching, and is connected only then", () => {
  const said = (agent) => DOTS_PROGRESS[dotsProgress(agent)];
  expect(said({ watching: false })).toBe("Waiting for ChatGPT to sign in");
  expect(said({ lastSeenAt: 5, watching: false })).toBe("Signed in, not watching yet");
  expect(said({ lastSeenAt: 5, watching: true })).toBe("Connected");
});
