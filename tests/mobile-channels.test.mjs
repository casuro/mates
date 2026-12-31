import { expect, test } from "bun:test";
import * as server from "../apps/web/convex/lib/mateRooms.ts";
import * as phone from "../apps/mobile/src/lib/channel-rules.ts";

// What the phone offers in a channel is what the server allows.

const as = (power, canManage = power >= 50) => ({ member: { power }, canManage });
const orgAdmin = as(0, true);

test("a name is written as the server writes it", () => {
  for (const name of ["Design Team", "--a  b--", "Été 2026!", "a_b-", "", "  "]) {
    for (const typing of [true, false]) expect(phone.channelSlug(name, typing)).toBe(server.channelSlug(name, typing));
  }
});

test("the limits are the server's", () => {
  for (const limit of ["NAME_MAX", "PURPOSE_MAX", "MEMBERS_MAX"]) expect(phone[limit]).toBe(server[limit]);
});

test("inviting follows the server", () => {
  for (const power of [0, 10, 50, 100]) {
    expect(phone.canInvite(as(power))).toBe(server.inviteRefusal({ kind: "user", power }) === null);
  }
  expect(phone.canInvite(orgAdmin)).toBe(true);
  expect(phone.canInvite({ member: null, canManage: false })).toBe(false);
});

test("removing follows the server, and never offers yourself", () => {
  for (const power of [0, 10, 50, 100]) {
    for (const target of [0, 10, 50, 100]) {
      for (const own of [true, false]) {
        const refusal = server.removeRefusal(
          { kind: "user", power, orgAdmin: false, ownsTarget: own },
          { power: target, ownsAgentHere: false, self: false },
        );
        expect(phone.canRemove(as(power), { you: false, power: target, ownerIsYou: own })).toBe(refusal === null);
      }
    }
  }
  expect(phone.canRemove(orgAdmin, { you: false, power: 100 })).toBe(true);
  expect(phone.canRemove(as(100), { you: true, power: 100 })).toBe(false);
});

test("editing is for the owner, an organization admin, or whose mate opened it", () => {
  const by = (standing, createdBy = "someone") => ({ ...standing, createdBy });
  expect(phone.canEdit(by(as(100)), [])).toBe(true);
  expect(phone.canEdit(by(orgAdmin), [])).toBe(true);
  expect(phone.canEdit(by(as(10)), ["mine"])).toBe(false);
  expect(phone.canEdit(by(as(0), "mine"), ["mine"])).toBe(true);
});

test("only public channels one is not in can be joined", () => {
  const all = [
    { type: "public", member: null },
    { type: "public", member: { power: 10 } },
    { type: "private", member: null },
  ];
  expect(phone.toJoin(all)).toEqual([all[0]]);
});

test("people are invited before mates", () => {
  const picked = [{ kind: "agent", n: 1 }, { kind: "user", n: 2 }, { kind: "agent", n: 3 }];
  expect(phone.inviteOrder(picked).map((p) => p.n)).toEqual([2, 1, 3]);
});

test("names read as a sentence", () => {
  expect(phone.namesThat(["A"], "leaves", "leave")).toBe("A leaves");
  expect(phone.namesThat(["A", "B", "C"], "leaves", "leave")).toBe("A, B and C leave");
});
