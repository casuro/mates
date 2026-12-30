import { afterEach, beforeEach, expect, test } from "bun:test";

// Deleting the computer of somebody who was removed
// (apps/agents/flue/src/sandboxes/desktop.ts deleteDesktop): the one this
// process knows and the one Casuro kept, and what is held here goes with it.

const { machines } = await import("../apps/agents/flue/src/sandboxes/providers/index.ts");
const { deleteDesktop, peekDesktop } = await import("../apps/agents/flue/src/sandboxes/desktop.ts");
const KEY = "org_acme:user_priya";
const held = () => globalThis.__casuroDesktops;

let kill, log, killed, answer;
beforeEach(() => {
  ({ kill } = machines);
  ({ log } = console);
  console.log = () => {};
  killed = [];
  answer = async () => true;
  machines.kill = async (id) => (killed.push(id), await answer(id));
  held().live.set(KEY, { sandboxId: "boat:new" });
  held().ids.set(KEY, "boat:new");
});
afterEach(() => {
  machines.kill = kill;
  console.log = log;
  held().live.delete(KEY);
  held().ids.delete(KEY);
});

test("the live computer and the one that was remembered are both deleted", async () => {
  await deleteDesktop(KEY, "boat:old");
  expect(killed.sort()).toEqual(["boat:new", "boat:old"]);
  expect(peekDesktop(KEY)).toBeUndefined();
  expect(held().ids.has(KEY)).toBe(false);
  await deleteDesktop(KEY); // nothing left: fine
  expect(killed).toHaveLength(2);
});

test("a provider that does not answer is asked again, and the computer is used no more", async () => {
  answer = async () => { throw new Error("down"); };
  await expect(deleteDesktop(KEY)).rejects.toThrow("down");
  expect(peekDesktop(KEY)).toBeUndefined();
  answer = async () => true;
  await deleteDesktop(KEY);
  expect(killed).toEqual(["boat:new", "boat:new"]);
});
