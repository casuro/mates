// The lessons Wingmate can teach on this Mac (mac-control.cjs): a folder with one Markdown file each, written by the person, or come from
// somebody else. What is in one is only ever words to show and to read. No Electron in this file, so tests run it.
//
//   ---
//   type: lesson
//   title: Make a checklist in Notes
//   description: Your first list with boxes to tick.
//   ---
//
//   1. Open the Notes app
//
//      Its window is in front when this is done.
//
// The numbered lines are the steps, and what stands under one is for Wingmate: how it is done, or how the screen looks then. Without numbers each
// heading is a step, or else each point of a list, or each paragraph. All other words say what the lesson is about.

const fs = require("node:fs");
const path = require("node:path");
const { writeFile } = require("./store.cjs");

const TITLE = 120, DESCRIPTION = 300, BODY = 20_000, STEPS = 30; // the longest title, description, text and lesson (src/Lessons.tsx)
const DO = 300, NOTES = 2000, ABOUT = 1000; // what Wingmate takes of a step and of the rest (native/mac/brain/freefall/brain/lesson.py)
const SAMPLE = `---
type: lesson
title: Make a checklist in Notes
description: Your first list with boxes to tick.
---

1. Open the Notes app

   It is done when a window of the Notes app is in front.
2. Make a new note

   The button is a square with a pencil. It is done when an empty note is open, with the cursor in it.
3. Type a title for your list, then press Return

   It is done when the first line has a title and the cursor is on the line below it.
4. Turn on a checklist and add two things to it

   The button is a round tick with lines beside it. It is done when at least two lines have a round box in front and words after it.
`;

const object = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
/** Without the characters nobody sees, in which a stranger's lesson could say something else to Wingmate than to the person. Those stay that join
 *  two emoji, or two letters of a script written with them, or belong to an emoji: the same rule as the cloud's (apps/web/src/lib/mate-file.ts). */
const LETTER = ["Arabic", "Syriac", "Nko", "Mongolian", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Khmer", "Myanmar"].map((s) => `\\p{Script=${s}}`).join("");
const JOINERS = new RegExp(`(?<=\\p{Extended_Pictographic})\\ufe0f|(?<=[0-9#*])\\ufe0f(?=\\u20e3)|(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}]\\ufe0f?)\\u200d(?=\\p{Extended_Pictographic})|(?<=[${LETTER}])[\\u200c\\u200d](?=[${LETTER}])|([\\u200c\\u200d\\ufe0f])`, "gu");
const seen = (v) => String(v ?? "").replace(/(?![\u200C\u200D\uFE0F])[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, "").replace(JOINERS, (sign, loose) => (loose ? "" : sign));
/** The same of a text with lines, as the server keeps it. */
const lines = (v) => seen(v).replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}/gu, "");
const line = (v) => (typeof v === "string" ? seen(v).replace(/[\s\p{Cc}]+/gu, " ").trim() : "");

// ---- the file ----

const FRONT = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/; // the line that ends it is one of its own

/** The texts at the top of a file, as YAML writes them: plain, quoted, or as a block under the name. What belongs to another name is left out. */
function readFront(text) {
  const found = {}, lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim() || /^\s*#/.test(lines[i]) || /^\s/.test(lines[i])) continue;
    const at = /^([\w-]+):(?:\s+(.*))?$/.exec(lines[i]);
    if (!at) throw new Error(`Line ${i + 2} at the top of the file is not "name: words".`);
    let value = (at[2] ?? "").trim();
    if (/^[>|][+-]?$/.test(value) || !value) {
      const block = [];
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1].trim())) block.push(lines[++i].trim());
      value = value ? block.join(" ") : "";
    } else if (value.startsWith('"')) {
      try { value = JSON.parse(value); } catch { throw new Error(`The quotes in line ${i + 2} at the top of the file do not fit.`); }
    } else if (value.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/.test(value)) throw new Error(`The quotes in line ${i + 2} at the top of the file do not fit.`);
      value = value.slice(1, -1).replaceAll("''", "'");
    } else value = value.replace(/\s+#.*$/, "");
    found[at[1].toLowerCase()] = value;
  }
  return found;
}
/** Quoted only where YAML would read something else. */
const written = (text) => (!text.includes("---") && /^[\p{L}\p{N}][^:#"'\\]*$/u.test(text) && !/^(?:true|false|null|yes|no|on|off|[\d.,_eE+-]+)$/i.test(text) ? text : JSON.stringify(text));

/** A file as its parts. Without anything at its top, its first heading is the title. */
function readFile(text) {
  const all = lines(text), top = FRONT.exec(all), front = top ? readFront(top[1] ?? "") : {};
  let body = all.slice(top?.[0].length ?? 0).trim(), title = line(front.title ?? front.name);
  const heading = /^# +(.+?)(?:\r?\n|$)/.exec(body);
  if (!title && heading) { title = plain(heading[1]); body = body.slice(heading[0].length).trim(); }
  return { title, description: line(front.description), body };
}
function lessonFile({ title, description, body }) {
  return `---\ntype: lesson\ntitle: ${written(line(title))}\n${line(description) ? `description: ${written(line(description))}\n` : ""}---\n\n${lines(body).trim()}\n`;
}

// ---- what is taught ----

const SIGNS = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** Words as they are read, without the marks of Markdown. */
const plain = (text) => line(text
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<(https?:[^>\s]+)>/g, "$1")
  .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2").replace(/(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, "$1").replace(/(?<!\w)_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, "$1")
  .replace(/`+([^`]+)`+/g, "$1").replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, name) => SIGNS[name]).replace(/\\([\\`*_{}[\]()#+.!<>-])/g, "$1"));
const START = /^\s*(?:>\s?)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,9}[.)]\s+)?/;
const words = (lines) => line(lines.filter((l) => !/^\s*(?:```|~~~|(?:[-*_]\s*){3,}$)/.test(l)).map((l) => plain(l.replace(START, ""))).join(" "));

/** Where each part that begins with `begins` starts, and what is beside them. A part of a list ends where the list does. */
function parted(lines, begins, list) {
  const parts = [], beside = [];
  let now = null, code = false, blank = false;
  for (const l of lines) {
    const fence = /^\s*(?:```|~~~)/.test(l);
    if (!code && begins(l)) parts.push(now = [l]);
    else {
      if (list && now && !code && l.trim() && !/^(?: {2,}|\t)/.test(l) && (blank || /^#/.test(l))) now = null;
      (now ?? beside).push(l);
    }
    if (fence) code = !code;
    blank = !l.trim();
  }
  return { parts, beside };
}

/** A text as steps, each with what its writer says about it, and the rest of the words. */
function stepsOf(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  let found = parted(lines, (l) => /^ {0,1}\d{1,9}[.)]\s+\S/.test(l), true);
  if (!found.parts.length) {
    const level = [1, 2, 3, 4].find((n) => parted(lines, (l) => l.startsWith(`${"#".repeat(n)} `)).parts.length > 1);
    if (level) found = parted(lines, (l) => l.startsWith(`${"#".repeat(level)} `));
  }
  if (!found.parts.length) found = parted(lines, (l) => /^[-*+]\s+\S/.test(l), true);
  if (!found.parts.length) {
    const blocks = String(body ?? "").split(/\r?\n\s*\r?\n/).filter((b) => b.trim());
    found = { parts: blocks.filter((b) => !/^#/.test(b)).map((b) => b.trim().split(/\r?\n/)), beside: blocks.filter((b) => /^#/.test(b)) };
  }
  const steps = found.parts.map(([first, ...rest]) => {
    const what = words([first]), notes = words(rest);
    return what.length > DO ? { do: `${what.slice(0, DO - 3).trimEnd()}...`, notes: line(`${what} ${notes}`).slice(0, NOTES) } : { do: what, notes: notes.slice(0, NOTES) };
  }).filter((s) => s.do);
  return { about: words(found.beside), steps };
}

/** What was written, or an error for the person. */
function readLesson(v) {
  if (!object(v) || typeof v.body !== "string") throw new Error("This is not a lesson.");
  const title = line(v.title), description = line(v.description), body = lines(v.body).trim();
  if (!title) throw new Error("The title is empty.");
  if (title.length > TITLE) throw new Error(`The title is longer than ${TITLE} characters.`);
  if (description.length > DESCRIPTION) throw new Error(`The description is longer than ${DESCRIPTION} characters.`);
  if (body.length > BODY) throw new Error(`The lesson is longer than ${BODY.toLocaleString("en-US")} characters.`);
  const { steps } = stepsOf(body);
  if (!steps.length) throw new Error("A lesson has at least one step.");
  if (steps.length > STEPS) throw new Error(`A lesson has at most ${STEPS} steps. This one has ${steps.length}.`);
  return { title, description, body };
}

// ---- the folder ----

/** `saved(id)`: one was written. */
function createLessons({ dir, saved = () => {} }) {
  const at = (id) => path.join(dir, `${id}.md`);
  const ids = () => fs.readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith(".")).map((n) => n.slice(0, -3));
  /** One that somebody spoiled by hand is still in the list, to be put right. */
  function one(id) {
    const text = fs.readFileSync(at(id), "utf8");
    let parts; try { parts = readFile(text); } catch { parts = { title: "", description: "", body: lines(text) }; }
    return { id, ...parts, title: parts.title || id, steps: stepsOf(parts.body).steps.length, updatedAt: fs.statSync(at(id)).mtimeMs };
  }
  function list() {
    try {
      if (!fs.existsSync(dir)) writeFile(at("make-a-checklist-in-notes"), SAMPLE);
      return ids().map(one).sort((a, b) => a.title.localeCompare(b.title));
    } catch { throw new Error("The lessons could not be opened."); }
  }
  /** Only ever the name of a file that is there, so that it leads nowhere else. */
  function known(id) {
    if (!fs.existsSync(dir) || !ids().includes(id)) throw new Error("There is no such lesson.");
    return id;
  }
  /** The disk is asked too: it takes more names for the same one than could be told here, as Straße and Strasse. */
  function free(title) {
    const name = seen(title.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60)) || "lesson", taken = new Set(ids().map((id) => id.normalize("NFC").toLowerCase()));
    for (let n = 1; ; n++) { const id = n === 1 ? name : `${name}-${n}`; if (!taken.has(id) && !fs.existsSync(at(id))) return id; }
  }
  /** A name a file here had before, if it leads nowhere else and nothing has it now. */
  const again = (id) => typeof id === "string" && /^[^./\0][^/\0]*$/.test(id) && !fs.existsSync(at(id));
  const draft = (id) => readLesson(one(known(id)));
  /** With an `id` it takes the place of that one, else it is a new one. Gives its id. `was`: what it was made from. Should another text stand there by now, that stays too, as a lesson of its own. `name`: what the file of a new one was called before. */
  function put(lesson) {
    const read = readLesson(lesson);
    list();
    const id = lesson.id !== undefined ? known(lesson.id) : again(lesson.name) ? lesson.name : free(read.title);
    if (lesson.id !== undefined && object(lesson.was)) {
      let now = null; try { now = draft(id); } catch { /* nothing to lose that could be taught */ }
      if (now && ![lesson.was, read].some((l) => lessonFile(l) === lessonFile(now))) put(now);
    }
    writeFile(at(id), lessonFile(read));
    const as = ids().find((n) => n === id) ?? ids().find((n) => n.normalize("NFC") === id.normalize("NFC")) ?? id; // as the folder lists it
    saved(as);
    return as;
  }
  return {
    list,
    /** As it is taught. */
    get(id) {
      const lesson = one(known(id)), { title, description, body } = readLesson(lesson), { about, steps } = stepsOf(body);
      return { title, about: line(`${description} ${about}`).slice(0, ABOUT), steps };
    },
    /** As it is passed on (cloud/lessons.cjs). */
    draft, put,
    has: (id) => fs.existsSync(dir) && ids().includes(id),
    /** Out of the list, and not erased. */
    putAside(id) { const to = path.join(dir, "..", "removed-lessons", `${id}-${Date.now()}.md`); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(at(known(id)), to); },
    /** As `put`. Gives the list, as `remove` does. */
    save(lesson) { put(lesson); return list(); },
    remove(id) { fs.rmSync(at(known(id))); return list(); },
    /** One that is being written, as its file, and a file as what is written. */
    file: (lesson) => lessonFile(object(lesson) ? lesson : {}),
    read: (text) => readFile(text),
  };
}

module.exports = { createLessons, readLesson, readFile, lessonFile, stepsOf, line, SAMPLE };
