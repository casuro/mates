import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { asksIn, toItems } from "../apps/desktop/electron/cloud/transcript.cjs";
import { rules, SERVER, standIn, until } from "./desktop-cloud-server.mjs";

// What a mate in the cloud does with cards and with agents outside Casuro, as its chat shows it.
setDefaultTimeout(30_000);
const JOB = "mates/outsideAgents:job", TEXTS = "mates/outsideAgents:jobTexts";
let n = 0;
const tool = (toolName, input, output, state = "output-available") => ({ type: "dynamic-tool", toolName, toolCallId: `t${++n}`, state, input, ...(output === undefined ? {} : { output }) });
const ask = (approvalId, agent = "Grok Bot") => tool("ask_outside_agent", { agent, task: "Find a pitch" }, { output: JSON.stringify({ approvalId, next: "Not sent yet" }) });
const text = (t) => ({ type: "text", text: t, state: "done" });
const at = (s) => new Date(1_800_000_000_000 + s * 1000).toISOString();
const says = (id, parts, s = 0) => ({ id, role: "assistant", purpose: "assistant", display: "visible", submissionId: id, timestamp: at(s), parts });
const known = (more = {}) => ({ agent: "Grok Bot", kind: "grok_bot", title: "Find a pitch", state: "working", ...more });

describe("a conversation as items", () => {
  const steps = (...parts) => toItems(rules, [says("a", parts)], [], { showWork: true }).map((i) => i.text);

  test("steps on the board are said in plain words, and a refusal is not said as done", () => {
    expect(steps(
      tool("project_list", {}, { output: "[]" }), tool("board_list", { project: "Test project" }, { output: "[]" }), tool("board_add_card", { title: "New\n website" }, { output: "{}" }),
      tool("board_update_card", { card: "k17abc" }, { output: "{}" }), ask("ap1"), tool("ask_outside_agent", { agent: "Muse", task: "x" }, { output: "Not asked: no such agent." }),
      tool("board_add_card", { title: "Again" }, { output: "Not done: no such project." }), tool("ask_outside_agent", { agent: "Muse" }, undefined, "input-available"), tool("board_list", {}, undefined, "input-available"),
      tool("lesson_list", {}, { output: "[]" }), tool("lesson_write", { title: "Send an invoice" }, { output: "{}" }), tool("lesson_write", { title: "Again" }, { output: "Not done: The title is empty." }),
    )).toEqual(["Looked at your projects", "Looked at the board: Test project", "Added a card: New website", "Updated a card", "Asked Grok Bot", "Asked Muse (failed)", "Added a card: Again (failed)", "Asking Muse", "Looking at the board", "Looked at your lessons", "Wrote a lesson: Send an invoice", "Wrote a lesson: Again (failed)"]);
  });

  test("a task stands once, under the message that first asked for it, with the steps shown or not", () => {
    const list = [says("a", [ask("ap1"), text("Say yes above.")]), says("b", [ask("ap1"), ask("ap2"), text("And another.")], 10), says("c", [text("Bye")], 20)];
    expect(asksIn(list)).toEqual(["ap1", "ap2"]);
    for (const showWork of [true, false]) {
      const items = toItems(rules, list, [], { showWork, job: (id) => known({ title: id }) });
      expect(items.filter((i) => i.kind !== "step").map((i) => i.text)).toEqual(["Say yes above.", "ap1", "And another.", "ap2", "Bye"]);
      expect(items.map((i) => i.at)).toEqual(items.map((i) => i.at).toSorted((a, b) => a - b));
    }
    expect(toItems(rules, list, [], { job: () => null }).some((i) => i.kind === "job")).toBe(false);
  });

  test("a step about an app carries its id, from the tool's answer only", () => {
    const output = { output: JSON.stringify({ appId: "a1" }) }, list = [says("a", [tool("build_app", { name: "Guest list" }, output), tool("web_search", {}, output), tool("change_app", { appId: "a8" }, undefined, "input-available"), text("It is being built.")])];
    for (const showWork of [true, false]) expect(toItems(rules, list, [], { showWork }).map((i) => i.app)).toEqual(["a1", undefined, undefined, undefined]);
  });

  test("the approval's id is taken from the tool's answer only", () => {
    const wrote = JSON.stringify({ approvalId: "ap9" });
    expect(asksIn([says("a", [tool("ask_outside_agent", { approvalId: "ap9" }, { output: "Not asked: it is empty." }), tool("web_search", {}, { output: wrote }), text(wrote), ask("")])])).toEqual([]);
    expect(asksIn([says("a", [tool("ask_outside_agent", {}, wrote)])])).toEqual(["ap9"]);
  });
});

describe("on Mates Cloud", () => {
  const secrets = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
  let dir, s, cloud, told;
  const make = () => createCloud({ dir, secrets, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, locale: "en-GB", openLink: (url) => s.opened.push(url), notify: (x) => told.push(x), on: {} });
  const signIn = async () => { cloud.start(); const done = cloud.signIn(); await until(() => s.opened.length, "the browser"); cloud.openUrl(s.back()); await done; await until(() => cloud.state().link === "ready", "the mates"); };
  const items = async () => (await cloud.chat("m1")).filter((i) => i.kind !== "step").map((i) => ({ kind: i.kind, text: i.text, ...(i.job ? { job: i.job } : {}) }));
  const card = async () => (await items()).find((i) => i.kind === "job")?.job;
  const live = (name) => [...s.convex.subs].filter((x) => x.name === name).length;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-outside-")); s = standIn(); s.refuse = {}; told = [];
    s.db[JOB] = null; s.db[TEXTS] = null;
    s.chat.user("m1", "Give it to Grok Bot", "s1"); s.chat.answer("m1", "s1", [ask("ap1"), text("Say yes above.")]); s.chat.end("m1", "s1");
    cloud = make();
  });
  afterEach(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test("the approval has the whole task, and is answered as any other", async () => {
    const detail = "Find a pitch.\n\nIn February.";
    s.db["mates/approvals:pendingForOwner"] = [{ approvalId: "ap1", mateId: "m1", mateName: "Mia", requesterName: "Mia", scope: "outside_agent", level: "full", detail, channelName: null, outsideAgent: "Grok Bot", outsideAgentKind: "grok_bot", createdAt: 5 }];
    await signIn();
    const need = await until(() => cloud.state().needs[0]);
    expect(need).toEqual({ id: "approve:ap1", mateId: "m1", at: 5, kind: "approve", always: null, outside: { agent: "Grok Bot", kind: "grok_bot" }, title: "Send this task to Grok Bot?", fields: [{ label: "Message", value: detail }] });
    await cloud.answer(need.id, { answer: "yes" });
    expect(s.called("mates/approvals:decide")).toEqual([{ approvalId: "ap1", decision: "approved" }]);
  });

  test("always is offered where the server knows it, answers the one task it was said to, and is not lost when it does not get through", async () => {
    const row = (approvalId, more) => ({ approvalId, mateId: "m1", mateName: "Mia", requesterName: "Mia", scope: "outside_agent", level: "full", detail: "Find a pitch.", channelName: null, outsideAgent: "Grok Bot", outsideAgentKind: "grok_bot", outsideAgentAutoSend: false, createdAt: 5, ...more });
    const name = "mates/approvals:pendingForOwner", decide = "mates/approvals:decide";
    s.db[name] = [row("ap1"), row("ap2", { createdAt: 6 }), row("ap3", { createdAt: 7, outsideAgentAutoSend: undefined }), row("ap4", { createdAt: 8, outsideAgentAutoSend: true })];
    await signIn(); await until(() => cloud.state().needs.length === 4);
    expect(cloud.state().needs.map((n) => n.always)).toEqual(["Always allow", "Always allow", null, null]);
    s.does = (called) => { if (called === decide) throw new TypeError("no connection"); };
    await expect(cloud.answer("approve:ap1", { answer: "always" })).rejects.toThrow("did not get through");
    expect(cloud.state().needs).toHaveLength(4);
    s.does = (called, { approvalId }) => { if (called === decide) s.set(name, s.db[name].filter((r) => r.approvalId !== approvalId)); };
    await cloud.answer("approve:ap1", { answer: "always" });
    await until(() => cloud.state().needs.length === 3);
    expect(cloud.state().needs.map((n) => n.id)).toEqual(["approve:ap2", "approve:ap3", "approve:ap4"]);
    await cloud.answer("approve:ap3", { answer: "always" }); // not offered: a plain yes
    expect(s.called(decide).slice(1)).toEqual([{ approvalId: "ap1", decision: "approved", always: true }, { approvalId: "ap3", decision: "approved" }]);
  });

  test("one sent without asking is a card at once, with nothing to answer", async () => {
    s.chat.answer("m1", "s2", [tool("ask_outside_agent", { agent: "Grok Bot", task: "x" }, { output: JSON.stringify({ approvalId: "ap5", sent: true, next: "Sent" }) })]);
    s.db[JOB] = ({ approvalId }) => (approvalId === "ap5" ? { agentName: "Grok Bot", agentKind: "grok_bot", title: "x", state: "submitted", createdAt: 100 } : null);
    await signIn(); await items();
    expect(await until(card, "the card")).toMatchObject({ state: "submitted", approvalId: "ap5" });
    expect(cloud.state().needs).toEqual([]);
  });

  test("there is no card until it is sent, then it is followed to its result, and is let go of with the chat's account", async () => {
    await signIn();
    expect((await items()).map((i) => i.kind)).toEqual(["user", "mate"]);
    await until(() => live(JOB) && live(TEXTS), "the task to be followed");
    s.set(TEXTS, { brief: "Find a pitch.\nIn February." });
    s.set(JOB, { agentName: "Grok Bot", agentKind: "grok_bot", title: "Find a pitch.", state: "submitted", createdAt: 100 });
    expect(await until(card, "the card")).toEqual({ agent: "Grok Bot", kind: "grok_bot", title: "Find a pitch.", state: "submitted", startedAt: 100, task: "Find a pitch.\nIn February.", approvalId: "ap1" });
    s.set(JOB, { ...s.db[JOB], state: "working", claimedAt: 200 });
    await until(async () => { const j = await card(); return j.state === "working" && j.startedAt === 200; });
    s.set(TEXTS, { brief: "Find a pitch.\nIn February.", result: "Pitch 9" });
    s.set(JOB, { ...s.db[JOB], state: "completed" });
    await until(async () => { const j = await card(); return j.state === "completed" && j.result === "Pitch 9"; });
    expect((await items()).map((i) => i.kind)).toEqual(["user", "mate", "job"]);
    await cloud.signOut();
    expect(live(JOB)).toBe(0);
  });

  test("as last seen it is there again before the server has said anything", async () => {
    s.db[JOB] = { agentName: "Muse", agentKind: "muse", title: "Find a pitch.", state: "failed", createdAt: 100, why: "It took too long." };
    await signIn();
    await cloud.chat("m1");
    expect(await until(card)).toMatchObject({ state: "failed", reason: "It took too long." });
    await cloud.close();
    s.refuse[JOB] = new Error("not now");
    cloud = make();
    cloud.start();
    await until(() => cloud.state().link === "ready");
    expect(await card()).toMatchObject({ agent: "Muse", state: "failed" });
  });

  test("the result comes to the mate as a signal: neither its text nor a message of the person is shown", async () => {
    await signIn();
    s.chat.add("m1", { type: "message-appended", message: { id: "sig", role: "system", purpose: "dispatch", display: "diagnostic", submissionId: "s2", timestamp: new Date().toISOString(), signal: { type: "outside_task.update", attributes: { state: "completed", agentName: "Grok Bot" } }, parts: [text("RAW")] } });
    s.chat.answer("m1", "s2", "Grok Bot found one."); s.chat.end("m1", "s2");
    await until(async () => (await items()).some((i) => i.text === "Grok Bot found one."));
    expect(JSON.stringify(await items())).not.toContain("RAW");
    expect((await items()).map((i) => i.kind)).toEqual(["user", "mate", "mate"]);
  });

  test("on a server without these functions the chat is as it was", async () => {
    const no = (name) => new Error(`[CONVEX] Could not find public function for '${name}'`);
    s.refuse[JOB] = no(JOB); s.refuse[TEXTS] = no(TEXTS);
    await signIn();
    await until(async () => (await items()).length === 2);
    s.chat.user("m1", "And?", "s2"); s.chat.answer("m1", "s2", "More"); s.chat.end("m1", "s2");
    await until(async () => (await items()).some((i) => i.text === "More"));
    expect((await items()).map((i) => i.kind)).toEqual(["user", "mate", "user", "mate"]);
    expect(cloud.state().link).toBe("ready");
  });
});
