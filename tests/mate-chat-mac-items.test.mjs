import { expect, test } from "bun:test";
import { preparedCopyAt } from "../apps/web/src/lib/mate-chat/app-cards.ts";
import { loadedSince, macOf, withMacItems } from "../apps/web/src/lib/mate-chat/mac-items.ts";
import { projectAgentTranscript } from "../apps/web/src/lib/mate-chat/project-transcript.ts";
import { applyEdits, editTurn } from "../apps/web/src/lib/mate-chat/transcript.ts";

// What was said to a mate on its owner's Mac, drawn in its chat on the web
// and the iPhone by when it was said. How it is
// kept is in mate-mac-items.test.mjs.

const T = Date.UTC(2026, 11, 25, 9);
const minute = (n) => T + n * 60_000;
const message = (role) => (id, at, text = id) => ({
  id,
  role,
  purpose: role,
  display: "visible",
  submissionId: `sub-${id}`,
  ...(at === null ? {} : { timestamp: new Date(minute(at)).toISOString() }),
  parts: [{ type: "text", text }],
});
const user = message("user");
const mate = message("assistant");
const item = (itemId, at, role = "user", deviceName = "Air") => ({ itemId, deviceName, at: minute(at), role, text: itemId });
const merge = (messages, items, hasOlder = false) => withMacItems(applyEdits(messages), items, { loaded: messages, hasOlder });
const texts = (messages) => messages.map((m) => m.parts[0].text);
const project = (messages, options = {}) =>
  projectAgentTranscript(messages, { leadKey: "mate", dataFor: (agent, { working }) => ({ agent, ...(working ? { working } : {}) }), ...options }).list;

test("items stand among the messages by when they were said", () => {
  const view = merge([user("u1", 0), mate("a1", 1), user("u2", 10), mate("a2", 11)], [item("m2", 6, "mate"), item("m1", 5), item("m3", 20)]);
  expect(texts(view)).toEqual(["u1", "a1", "m1", "m2", "u2", "a2", "m3"]);
  expect(view.map((m) => macOf(m))).toEqual([null, null, "Air", "Air", null, null, "Air"]);
  expect(view[2]).toMatchObject({ id: "mac:m1", role: "user", timestamp: new Date(minute(5)).toISOString() });
  expect(view[3].role).toBe("assistant");
});

test("the conversation's own order is kept whatever its times say, and an item given twice is drawn once", () => {
  const view = merge([user("u1", 5), mate("a1", 3), user("u2", 9)], [item("m1", 4), item("m1", 4)]);
  expect(texts(view)).toEqual(["m1", "u1", "a1", "u2"]);
});

test("a message on its way stays the newest", () => {
  expect(texts(merge([user("u1", 0), user("sending", null)], [item("m1", 5)]))).toEqual(["u1", "m1", "sending"]);
});

test("an edit cuts the conversation, not what was said on the Mac", () => {
  const messages = [user("u1", 0), mate("a1", 1), user("u2", 10, editTurn("u1", "again")), mate("a2", 11)];
  expect(texts(merge(messages, [item("m1", 5), item("m2", 6, "mate")]))).toEqual(["m1", "m2", "again", "a2"]);
});

test("items older than the loaded page wait for it", () => {
  const page = [user("u5", 50), mate("a5", 51)];
  const items = [item("old", 5), item("new", 55)];
  expect(texts(merge(page, items, true))).toEqual(["u5", "a5", "new"]);
  expect(texts(merge(page, items, false))).toEqual(["old", "u5", "a5", "new"]);
  // The page counts as it was read: an edit in it may have cut its start.
  const edited = [user("u5", 50), mate("a5", 51), user("u6", 60, editTurn("u5", "again"))];
  expect(texts(merge(edited, [item("mid", 55)], true))).toEqual(["mid", "again"]);
  expect(merge([], items, true)).toEqual([]);
  expect(loadedSince(page)).toBe(minute(50));
  expect(loadedSince([])).toBeNull();
});

test("a chat Mates has no conversation for yet is the items alone", () => {
  expect(texts(merge([], [item("m1", 5), item("m2", 6, "mate")]))).toEqual(["m1", "m2"]);
});

test("without items the list is the one given", () => {
  const messages = [user("u1", 0)];
  expect(withMacItems(messages, [], { loaded: messages, hasOlder: false })).toBe(messages);
});

test("the first of a run names its Mac", () => {
  // A note the chat never shows does not break the run.
  const note = { ...message("system")("note", 7), purpose: "dispatch", display: "hidden" };
  const view = merge(
    [user("u1", 0), note, user("u2", 10)],
    [item("m1", 5), item("m2", 6, "mate"), item("m3", 8), item("m4", 9, "user", "Studio"), item("m5", 12, "user", "Studio")],
  );
  const said = (mac, opensRun) => ({ mac, opensRun, fixed: true });
  expect(project(view).map((m) => m.metadata?.custom ?? null)).toEqual([
    null,
    said("Air", true),
    said("Air", false),
    said("Air", false),
    said("Studio", true),
    null,
    said("Studio", true),
  ]);
});

test("a copy to share prepared on the Mac has its card under that reply, after its last words", () => {
  const ready = (id, at) => ({ ...item(id, at, "mate"), share: true });
  const at = (items) => { const list = project(merge([user("u1", 0), mate("a1", 1), user("u9", 30), mate("a9", 31)], items)); return list[preparedCopyAt(list)]?.content.at(-1).text; };
  expect(at([item("m1", 5), ready("m2", 6), item("m3", 7, "mate"), item("m4", 8), item("m5", 9, "mate")])).toBe("m3");
  expect(at([item("m1", 5), ready("m2", 6)])).toBe("m2");
  expect(at([item("m1", 5), item("m2", 6, "mate")])).toBeUndefined();
});

test("a reply from the Mac is never the one being worked on", () => {
  const view = project(merge([user("u1", 0), mate("a1", 1)], [item("m1", 5, "mate")]), { leadWorking: true });
  const badges = view.filter((m) => m.role === "assistant").map((m) => m.content[0].data);
  expect(badges).toEqual([{ agent: "mate", working: true }, { agent: "mate" }]);
});

test("a message that joined a running reply keeps its place beside the Mac's", () => {
  const reply = {
    ...mate("a1", 1),
    parts: [
      { type: "dynamic-tool", toolName: "bash", toolCallId: "c1", state: "output-available", input: {}, output: "" },
      { type: "data-delivery", data: { joined: [{ text: "also", after: "c1" }] } },
      { type: "text", text: "done" },
    ],
  };
  const view = project(merge([user("u1", 0), reply, user("u2", 4, "also")], [item("m1", 2), item("m2", 3, "mate")]), {
    includeToolCalls: true,
    deliveryPart: "delivery",
  });
  expect(view.map((m) => m.id)).toEqual(["u1", "a1-lead-0", "u2", "a1-lead-1", "mac:m1", "mac:m2"]);
});
