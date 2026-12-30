import { beforeEach, describe, expect, test } from "bun:test";
import { createGiven } from "../apps/desktop/electron/cloud/given.cjs";
import { createNotices } from "../apps/desktop/electron/notices.cjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("the notifications of this Mac", () => {
  let shown, asked, mode, inFront, opened, told, notices, fate;
  class Notification {
    static isSupported() { asked++; return true; }
    constructor(words) { this.words = words; this.on_ = {}; }
    on(what, cb) { this.on_[what] = cb; }
    show() { shown.push({ ...this.words, click: () => this.on_.click() }); this.on_[fate]?.(); }
  }
  const words = () => shown.map(({ title, body }) => ({ title, body }));
  const ends = (name, more = {}) => notices.take({ kind: "done", key: name, to: name, title: name, body: `${name} is done`, ...more });
  beforeEach(() => {
    shown = []; asked = 0; mode = undefined; inFront = false; opened = []; told = 0; fate = "show";
    notices = createNotices({ Notification, kept: { read: () => mode, write: (m) => { mode = m; } }, quiet: () => inFront, open: (to) => opened.push(to), changed: () => told++, hold: 20, lateHold: 30, lateMost: 200 });
  });

  test("one that ended is told as itself, and a click opens it", async () => {
    ends("Mia");
    expect(shown).toEqual([]);
    await sleep(40);
    expect(words()).toEqual([{ title: "Mia", body: "Mia is done" }]);
    shown[0].click();
    expect(opened).toEqual(["Mia"]);
  });

  test("those that end together are one, which opens the window", async () => {
    for (const name of ["Mia", "Max", "Bo", "Ada"]) ends(name);
    ends("Mia", { body: "Once more" });
    await sleep(40);
    expect(words()).toEqual([{ title: "4 mates finished", body: "Max, Bo, Ada, Mia" }]);
    shown[0].click();
    expect(opened).toEqual([null]);
  });

  test("one about several says what became of them", async () => {
    const title = async (...list) => { shown = []; list.forEach(([kind, app], i) => ends(`n${i}`, { kind, app })); await sleep(40); return shown[0].title; };
    expect(await title(["failed"], ["failed"])).toBe("2 mates could not finish");
    expect(await title(["done"], ["failed"], ["done"])).toBe("2 finished, 1 could not");
    expect(await title(["done", true], ["done", true])).toBe("2 apps finished");
    expect(await title(["done", true], ["done"])).toBe("2 finished");
    for (const n of "abcdef") ends(n);
    await sleep(40);
    expect(shown.at(-1).body).toBe("a, b, c and 3 more");
  });

  test("what waits for the person does not wait itself, nor is it bundled", () => {
    for (const n of ["Mia", "Max"]) notices.take({ kind: "needs", key: n, to: n, title: `${n} needs you`, body: "May I?" });
    expect(words().map((n) => n.title)).toEqual(["Mia needs you", "Max needs you"]);
  });

  test("what ended while the app was closed is one line, however slowly it is found", async () => {
    const at = Date.now() - 3_600_000;
    ends("Mia", { at }); await sleep(15); ends("Max", { at }); await sleep(15); ends("Bo", { at });
    ends("Ada", { at: Date.now() });
    await sleep(70);
    expect(words().map((n) => n.title).sort()).toEqual(["3 mates finished", "Ada"]);
  });

  test("nothing while the window is in front, also when it came to the front meanwhile", async () => {
    inFront = true;
    ends("Mia"); notices.take({ kind: "needs", key: "Mia", title: "Mia needs you", body: "" });
    inFront = false;
    ends("Max");
    inFront = true;
    await sleep(40);
    expect(shown).toEqual([]);
  });

  test("Needs you and Off", async () => {
    const all = async () => { shown = []; ends("Mia"); ends("Max", { kind: "failed" }); notices.take({ kind: "needs", title: "need", body: "" }); notices.take({ kind: "card", title: "card", body: "" }); await sleep(40); return shown.map((n) => n.title); };
    expect(notices.state()).toEqual({ mode: "all" });
    expect(await all()).toEqual(["need", "card", "1 finished, 1 could not"]);
    notices.choose("needs");
    expect(await all()).toEqual(["need", "card"]);
    notices.choose("off");
    expect(await all()).toEqual([]);
    ends("Mia");
    expect(() => notices.choose("some")).toThrow();
    expect(notices.state()).toEqual({ mode: "off" });
  });

  test("macOS asks after the first message, not at the start, and not of someone who wants none", () => {
    mode = "off"; notices.ask();
    expect(asked).toBe(0);
    mode = "all"; notices.state();
    expect(asked).toBe(0);
    notices.ask(); notices.ask();
    expect(asked).toBe(1);
  });

  test("one macOS refuses is known, until one is shown or the person went to allow it", () => {
    const need = () => notices.take({ kind: "needs", title: "need", body: "" });
    fate = "failed"; need();
    expect(notices.state()).toEqual({ mode: "all", blocked: true });
    expect(told).toBe(1);
    fate = "show"; need();
    expect(notices.state()).toEqual({ mode: "all" });
    fate = "failed"; need(); notices.looked();
    expect(notices.state()).toEqual({ mode: "all" });
  });
});

describe("cards given by someone else", () => {
  const card = (id, at) => ({ _id: id, projectId: "p1", title: `Card ${id}`, by: { kind: "user", id: "u2", name: "Omar" }, at });
  test("the first list is old news, and then each card is told once, several in one", () => {
    const kept = {}, said = [], heard = createGiven({ seen: { read: (o) => kept[o], write: (o, at) => { kept[o] = at; } }, notify: (n) => said.push(n), line: (t) => t });
    heard("org1", [card("a", 5)]); heard("org1", [card("a", 5)]);
    expect(said).toEqual([]);
    heard("org1", [card("b", 7), card("a", 5)]);
    expect(said).toEqual([{ kind: "card", card: { projectId: "p1", cardId: "b" }, title: "Omar gave you a card", body: "Card b" }]);
    heard("org1", [card("a", 5)]); // one was taken back
    heard("org1", [card("b", 7), card("a", 5)]);
    expect(said.length).toBe(1);
    heard("org1", [card("d", 9), card("c", 8), card("b", 7)]);
    expect(said[1]).toEqual({ kind: "card", card: { projectId: "p1", cardId: "d" }, title: "2 cards for you", body: "Card d, Card c" });
    heard("org2", []); heard("org2", [card("z", 1)]);
    expect(said.length).toBe(3);
  });
});
