import { afterEach, beforeEach, expect, test } from "bun:test";
import { createLessonLinks, lessonIn, readLink } from "../apps/desktop/electron/cloud/lesson-links.cjs";

// A lesson somebody shared, by its link: which links are taken, and what may come back. What is asked here is a real server on this computer.

const HOSTED = "https://app.example.com", TOKEN = "k3JdfWq0_mZp-7Ty1LsvB9xN";
const one = { title: "Write a mail", description: "A first one", body: "1. Open Mail\n\n   Its window is in front.\n2. Press **New Message**" };
let server, asked, answer, links;
const url = (rest = `/lesson/${TOKEN}`) => `${server.url.origin}${rest}`;
beforeEach(() => {
  asked = []; answer = () => Response.json(one);
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => { asked.push({ path: new URL(req.url).pathname, method: req.method, cookie: req.headers.get("cookie"), as: req.headers.get("authorization") }); return answer(req); } });
  links = createLessonLinks({ appUrl: () => server.url.origin, hosted: HOSTED, wait: 300 });
});
afterEach(() => server.stop(true));

test("an address of the app names a shared lesson, one's own, or nothing of the kind", () => {
  const at = (rest) => lessonIn(`ai.casuro.app://${rest}`, "ai.casuro.app");
  expect(at(`lesson?link=${encodeURIComponent(`${HOSTED}/lesson/${TOKEN}`)}`)).toEqual({ link: `${HOSTED}/lesson/${TOKEN}` });
  expect(at("lesson/?key=3f1c9b2e-aaaa")).toEqual({ key: "3f1c9b2e-aaaa" });
  expect(at("lesson")).toEqual({ link: "" });
  for (const other of ["callback?state=1&link=x", "lesson/more?link=x", "lessons?link=x"]) expect(at(other)).toBe(null);
  expect(lessonIn(`other.app://lesson?link=x`, "ai.casuro.app")).toBe(null);
  expect(lessonIn("no address", "ai.casuro.app")).toBe(null);
});

test("a link is taken from the hosted service and the server one is connected to, and from nowhere else", () => {
  const from = (text, own = "https://mates.own.test") => readLink(text, [HOSTED, own]);
  expect(from(`${HOSTED}/lesson/${TOKEN}`)).toEqual({ origin: HOSTED, token: TOKEN });
  expect(from(`  ${HOSTED}/lesson/${TOKEN}?from=mail#top\n`)).toEqual({ origin: HOSTED, token: TOKEN });
  expect(from(`https://mates.own.test/lesson/${TOKEN}`).origin).toBe("https://mates.own.test");
  expect(from(`http://localhost:3000/lesson/${TOKEN}`, "http://localhost:3000").origin).toBe("http://localhost:3000");
  for (const host of ["https://evil.test", "https://app.example.com.evil.test", "https://app-example.com", "https://app.example.com:8443", "https://аpp.example.com", "http://localhost:3000"]) {
    expect(() => from(`${host}/lesson/${TOKEN}`)).toThrow("on a server that this app is not connected to");
  }
  const not = ["", "lesson", TOKEN, `http://app.example.com/lesson/${TOKEN}`, `https://app.example.com@evil.test/lesson/${TOKEN}`, `https://me:word@app.example.com/lesson/${TOKEN}`, `${HOSTED}/lesson/${TOKEN}/more`, `${HOSTED}/lesson/${TOKEN}/`, `${HOSTED}/a/lesson/${TOKEN}`,
    `${HOSTED}/lesson/short`, `${HOSTED}/lesson/${"a".repeat(129)}`, `${HOSTED}/lesson/${TOKEN}%2F..`, `javascript:alert(1)//lesson/${TOKEN}`, `file:///lesson/${TOKEN}`, `${HOSTED}/lesson/${TOKEN}?${"a".repeat(2000)}`];
  for (const text of not) expect(() => from(text)).toThrow("This is not a link to a lesson.");
});

test("what is behind it is read without a word about the person, and comes with its steps", async () => {
  expect(await links.look(url())).toEqual({ ...one, steps: ["Open Mail", "Press New Message"] });
  expect(asked).toEqual([{ path: `/api/lesson/${TOKEN}`, method: "GET", cookie: null, as: null }]);
  await expect(links.look("https://evil.test/lesson/" + TOKEN)).rejects.toThrow("not connected to");
  expect(asked).toHaveLength(1);
});

test("one that is gone says so, and one that cannot be reached says that", async () => {
  answer = () => Response.json({ error: "gone" }, { status: 404 });
  await expect(links.look(url())).rejects.toThrow("This lesson is no longer shared.");
  answer = () => Response.json({ error: "unavailable" }, { status: 503 });
  await expect(links.look(url())).rejects.toThrow("could not be opened");
});

test("it is not followed to another place", async () => {
  answer = (req) => (new URL(req.url).pathname.startsWith("/api/") ? Response.redirect(url("/elsewhere"), 302) : Response.json(one));
  await expect(links.look(url())).rejects.toThrow("could not be opened");
  expect(asked).toHaveLength(1);
});

test("an answer that takes too long is given up, before it begins and in the middle", async () => {
  answer = () => new Promise(() => {});
  await expect(links.look(url())).rejects.toThrow("could not be opened");
  answer = () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"title":"')); } }));
  await expect(links.look(url())).rejects.toThrow("could not be opened");
});

test("what never ends is not read to its end", async () => {
  let sent = 0;
  answer = () => new Response(new ReadableStream({ async pull(c) { sent += 50_000; c.enqueue(new Uint8Array(50_000).fill(97)); await Bun.sleep(1); } }));
  await expect(links.look(url())).rejects.toThrow("This is not a lesson.");
  await Bun.sleep(50);
  expect(sent).toBeLessThan(2_000_000);
});

test("only a lesson is taken for one", async () => {
  for (const [said, why] of [["<html>", "This is not a lesson."], ["null", "This is not a lesson."], ["[]", "This is not a lesson."], [JSON.stringify({ title: "a" }), "This is not a lesson."], [JSON.stringify({ ...one, title: "" }), "The title is empty."], [JSON.stringify({ ...one, body: "x".repeat(20_001) }), "longer than"], [JSON.stringify({ ...one, body: " " }), "at least one step"]]) {
    answer = () => new Response(said);
    await expect(links.look(url())).rejects.toThrow(why);
  }
});

test("characters nobody sees do not come along", async () => {
  const hidden = String.fromCodePoint(0xe0041, 0xe0042);
  answer = () => Response.json({ title: `A${hidden}`, description: `B${hidden}`, body: `1. Go${hidden}` });
  expect(await links.look(url())).toEqual({ title: "A", description: "B", body: "1. Go", steps: ["Go"] });
});
