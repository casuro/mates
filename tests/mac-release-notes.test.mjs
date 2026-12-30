import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { compare, installedNote, ours, readyNote } from "../apps/desktop/src/whats-new.ts";
import { noteBySlug, releaseNotes, versionSlug } from "../apps/web/src/lib/mac-release-notes.ts";

// What is new in the Mac app: the one list, which is empty until an edition has news of its own (EDITIONS.md), and what the app picks from it.

const web = path.join(import.meta.dir, "../apps/web");
const note = (version, more = {}) => ({ version, title: `News of ${version}`, text: "Something new.", url: `https://mates.example/changelog/${versionSlug(version)}`, ...more });

test("every entry is whole, newest first, and points at our own pages", () => {
  releaseNotes.forEach((n, i) => {
    expect(Object.keys(n).filter((k) => !["version", "title", "text", "url", "picture"].includes(k))).toEqual([]);
    expect(n.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(n.title.trim()).toBe(n.title);
    expect(n.title.length).toBeGreaterThan(0);
    expect(n.title.length).toBeLessThanOrEqual(60);
    expect(n.text.trim()).toBe(n.text);
    expect(n.text.length).toBeLessThanOrEqual(320);
    expect(n.title + n.text).not.toMatch(/[\u2014<>]/);
    expect(n.url).toEndWith(`/changelog/${versionSlug(n.version)}`);
    expect(noteBySlug(versionSlug(n.version))).toBe(n);
    if (n.picture) {
      expect(n.picture).toBe(`${n.url}.png`);
      const png = fs.readFileSync(path.join(web, "public", new URL(n.picture).pathname));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(png.readUInt32BE(16) / png.readUInt32BE(20)).toBeCloseTo(16 / 9, 2);
      expect(png.length).toBeLessThan(1_000_000);
    }
    if (i) expect(compare(releaseNotes[i - 1].version, n.version)).toBeGreaterThan(0);
  });
});

test("after an update: the newest since the last one that has something to tell, once", () => {
  const all = [note("0.0.10", { text: "" }), note("0.0.9"), note("0.0.3"), note("0.0.2"), note("0.0.1")];
  expect(installedNote("0.0.10", "0.0.2", all)?.version).toBe("0.0.9");
  expect(installedNote("0.0.3", "0.0.2", all)?.version).toBe("0.0.3");
  expect(installedNote("0.0.10", "0.0.9", all)).toBeUndefined();
  expect(installedNote("0.0.9", "0.0.9", all)).toBeUndefined();
  // 0.0.1 did not keep what it had shown, and an older one was put back.
  expect(installedNote("0.0.2", null, all)?.version).toBe("0.0.2");
  expect(installedNote("0.0.1", null, all)).toBeUndefined();
  expect(installedNote("0.0.3", "0.0.9", all)).toBeUndefined();
});

test("a version that is ready brings its news from the feed, if it is news", () => {
  const ready = (notes, state = "ready") => ({ version: "0.0.3", state, notes });
  expect(readyNote(ready(note("0.0.3")), "0.0.2")?.version).toBe("0.0.3");
  expect(readyNote(ready(note("0.0.3"), "downloading"), "0.0.2")).toBeUndefined();
  for (const odd of [undefined, null, {}, note("0.0.2"), note("0.0.3", { text: "" }), note("0.0.3", { title: { evil: 1 } })]) expect(readyNote(ready(odd), "0.0.2")).toBeUndefined();
  expect(readyNote(undefined, "0.0.2")).toBeUndefined();
});

test("the card opens and draws nothing but our own pages, and none where there are none", () => {
  const home = "https://mates.example/changelog";
  expect(ours("https://mates.example/changelog/0-0-2", home)).toBe("https://mates.example/changelog/0-0-2");
  for (const url of ["http://mates.example/", "https://mates.example.evil.example/", "https://mates.example@evil.example/", "https://mates.example:8443/", "javascript:alert(1)", "file:///etc/hosts", "", undefined]) expect(ours(url, home)).toBeUndefined();
  expect(ours("https://mates.example/changelog/0-0-2", "")).toBeUndefined();
});
