// A mate as one Markdown file: all that is needed to make it again, and plain
// enough for a person to read and change. Read and written here only, by the
// web app and its server, with nothing imported, so any other program can take
// this file as it is. Whoever shares one shares exactly its text.
//
//   ---
//   type: mate
//   name: Nova
//   description: Helps first-year students with statistics.
//   face: koala
//   voice: marin
//   picture: own
//   ---
//
//   What it does, in plain words.
//
//   ## What it knows
//   - One fact on each line
//
//   ## Routines
//   - Weekly plan: every Monday at 08:00
//     What to do each time.
//
//   ## Lessons
//   ### Make a checklist in Notes
//   > Your first list with boxes to tick.
//
//   1. Open the Notes app
//
//   ## Apps
//   - [Booking page](https://booking.example.com/)
//
// "picture: own" says that the mate's own picture goes along, which no text can
// hold: whoever shares the file keeps it beside it. Without the line, or the
// picture, the mate is the animal in "face".
//
// The sections may be missing and stand in any order. One with another name is
// part of the job. Only words that would be taken for a part of the file are
// written with a backslash in front: "## " and "### " in a lesson, the names of
// the four sections, and a block of code that never ends.

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type Day = (typeof DAYS)[number];
/** When a routine runs, by the clock of whoever has the mate. */
export type When = { every: "minutes"; minutes: number } | { every: "day" | "weekday" | Day; at: string };
export interface MateFile {
  name: string;
  description: string;
  /** Ids of its animal, its colour and its voice; "" is none. One the reader does not know is as good as none. */
  face: string;
  color: string;
  voice: string;
  /** Its own picture goes along, and is shown in place of the animal. */
  picture?: true;
  job: string;
  knows: string[];
  routines: { name: string; when: When; task: string }[];
  lessons: { title: string; description: string; body: string }[];
  apps: { name: string; url: string }[];
}

export const FILE_MAX = 200_000;
/** The job with what it knows, as the mate gets it (jobOf). The Mac app keeps no more of a job. */
export const JOB_MAX = 4000;
export const NAME_MAX = 40;
export const DESCRIPTION_MAX = 500;
const LESSONS_MAX = 50, LESSON_TITLE_MAX = 120, LESSON_DESCRIPTION_MAX = 300, LESSON_MAX = 20_000;
export const ROUTINE_NAME_MAX = 80;
const ROUTINES_MAX = 20, TASK_MAX = 4000;
const MINUTES_MIN = 5, MINUTES_MAX = 44_640;
const APPS_MAX = 20;

/** A mark of exactly this text, and of the pictures beside it by their own marks, which tells whoever adds the mate that it is still what they looked at. */
export async function markOf(text: string, pictures: string[] = []): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pictures.length ? JSON.stringify([text, ...pictures]) : text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ---- words ----

/** What nobody sees: marks of direction, tags, fillers, signs that only choose how another is drawn, and what is no character. */
const UNSEEN = /(?![\u200c\u200d\ufe0f])[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu;
/** Of the three that are left, those that do something: U+FE0F after an emoji or in a keycap, U+200D between two emoji, and U+200C and U+200D between letters of the scripts written with them. */
const LETTER = ["Arabic", "Syriac", "Nko", "Mongolian", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Khmer", "Myanmar"].map((script) => `\\p{Script=${script}}`).join("");
const JOINERS = new RegExp(
  "(?<=\\p{Extended_Pictographic})\\ufe0f|(?<=[0-9#*])\\ufe0f(?=\\u20e3)" +
    "|(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}]\\ufe0f?)\\u200d(?=\\p{Extended_Pictographic})" +
    `|(?<=[${LETTER}])[\\u200c\\u200d](?=[${LETTER}])` +
    "|([\\u200c\\u200d\\ufe0f])",
  "gu",
);
/**
 * A text without the characters nobody sees, in which a stranger's could say
 * something else to a mate than to the person. The lessons go by the same rule
 * (convex/lessons/lessons.ts, and the Mac app's electron/lessons.cjs).
 */
export const withoutUnseen = (text: string): string => text.replace(UNSEEN, "").replace(JOINERS, (sign, loose?: string) => (loose ? "" : sign));
const seen = (text: string) => withoutUnseen(text.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n")).replace(/(?![\n\t])\p{Cc}/gu, "");
/** In one line. */
const line = (text: string) => seen(text).replace(/\s+/g, " ").trim();
const block = (text: string) => seen(text).replace(/^[^\S\n]+$/gm, "").trim();
const id = (text: string) => (/^[a-z0-9][a-z0-9-]{0,39}$/.test(line(text).toLowerCase()) ? line(text).toLowerCase() : "");
const count = (n: number) => n.toLocaleString("en-US");

/** A link that is only an address of the web, or "". */
function address(text: string): string {
  try {
    const url = new URL(text.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href.replace(/\(/g, "%28").replace(/\)/g, "%29") : "";
  } catch {
    return "";
  }
}

// ---- the lines that hold the file together ----

const SECTION = /^##[ \t]+(what it knows|routines|lessons|apps)[ \t]*:?[ \t]*#*[ \t]*$/i;
type Section = "what it knows" | "routines" | "lessons" | "apps";
const HEADING = /^##(?:\s|$)/;
const LESSON = /^###(?:\s+(.*))?$/;
const BULLET = /^[-*+]\s+/;
/** Words that stay words: one backslash goes when they are read. */
const ESCAPED = /^\s*\\+(?:`{3}|~{3}|#{2,3}(?:\s|$))/;
const freed = (l: string) => (ESCAPED.test(l) ? l.replace("\\", "") : l);
const held = (l: string) => l.replace(/^\s*/, "$&\\");

/** Which lines are in a block of code, its first and last included. One that does not end before the next section is none. */
function inCode(lines: string[]): boolean[] {
  const marks = lines.map((l) => {
    const at = /^\s*(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(l);
    const mark = at?.[1] ?? at?.[2];
    return mark ? { sign: mark[0], size: mark.length, bare: l.trim() === mark } : null;
  });
  const sections = lines.map((l) => SECTION.test(l));
  const inside = new Array<boolean>(lines.length).fill(false);
  // Looked for and not found, so that it is not looked for again from each line.
  const endless = new Map<string, { size: number; until: number }>();
  for (let i = 0; i < lines.length; i++) {
    const open = marks[i];
    if (!open) continue;
    const known = endless.get(open.sign);
    if (known && open.size >= known.size && i < known.until) continue;
    let end = i + 1;
    while (end < lines.length && !sections[end] && !(marks[end]?.bare && marks[end]!.sign === open.sign && marks[end]!.size >= open.size)) end++;
    if (end >= lines.length || sections[end]) {
      endless.set(open.sign, { size: open.size, until: end });
      continue;
    }
    inside.fill(true, i, end + 1);
    i = end;
  }
  return inside;
}

/** A text that says the same when it is read out of the file again. `parts`: headings that would begin something else there. */
function kept(text: string, parts?: RegExp): string {
  const lines = text.split("\n").map((l) => (ESCAPED.test(l) || SECTION.test(l) ? held(l) : l));
  const inside = inCode(lines);
  return lines.map((l, i) => (!inside[i] && (/^\s*(?:`{3}[^`]*$|`{4,}[^`]*$|~{3})/.test(l) || parts?.test(l)) ? held(l) : l)).join("\n");
}

// ---- its top ----

/** The names and words at the top, as YAML writes them: plain, quoted, or as a block under the name. */
function readTop(lines: string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim() || /^[\s#]/.test(lines[i])) continue;
    const at = /^([\w-]+):(?:\s+(.*))?$/.exec(lines[i]);
    if (!at) throw new Error(`Line ${i + 2} at the top of the file is not "name: words".`);
    let value = (at[2] ?? "").trim();
    const wrong = `The quotes in line ${i + 2} at the top of the file do not fit.`;
    if (/^[>|][+-]?$/.test(value)) {
      const words: string[] = [];
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1])) words.push(lines[++i].trim());
      value = words.join(" ");
    } else if (value.startsWith('"')) {
      try {
        value = String(JSON.parse(value));
      } catch {
        throw new Error(wrong);
      }
    } else if (value.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/.test(value)) throw new Error(wrong);
      value = value.slice(1, -1).replaceAll("''", "'");
    } else value = value.replace(/(?:^|\s+)#.*$/, "");
    found.set(at[1].toLowerCase(), line(value));
  }
  return found;
}
const isOwn = (top: Map<string, string>) => top.get("picture")?.toLowerCase() === "own";

/** What the mate of this text looks like, also while it is being written and the rest cannot be read yet. */
export function lookOf(text: string): Pick<MateFile, "face" | "picture"> {
  const lines = block(text).split("\n"), end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  try {
    const top = readTop(/^---\s*$/.test(lines[0]) ? lines.slice(1, Math.max(end, 1)) : []);
    return { face: id(top.get("face") ?? ""), ...(isOwn(top) ? { picture: true } : {}) };
  } catch {
    return { face: "" };
  }
}

/** Quoted only where YAML would read something else. */
const written = (text: string) => (/^[\p{L}\p{N}][^:#"'\\]*$/u.test(text) && !/^(?:true|false|null|yes|no|on|off|[\d.,_eE+-]+)$/i.test(text) ? text : JSON.stringify(text));

// ---- when a routine runs ----

const ROUTINE = /^[-*+]\s+(.+):\s*((?:every|daily|hourly|weekdays|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b.*)$/i;

/** The time in words, or null when they name none. */
export function whenOf(text: string): When | null {
  const words = text.toLowerCase().replace(/[.\s]+$/, "").replace(/\s+/g, " ");
  const often = words === "hourly" ? ["", "", "hour"] : /^every (?:(\d{1,5}) )?(minute|hour)s?$/.exec(words);
  if (often) return { every: "minutes", minutes: Number(often[1] || 1) * (often[2] === "hour" ? 60 : 1) };
  const at = /^(?:every )?(day|daily|weekday|(?:mon|tues|wednes|thurs|fri|satur|sun)day)s? at (\d{1,2})(?:[:.](\d{2}))? ?(am|pm)?$/.exec(words);
  if (!at) return null;
  const [, day, hours, minutes = "00", half] = at;
  const hour = half ? (Number(hours) % 12) + (half === "pm" ? 12 : 0) : Number(hours);
  if (hour > 23 || Number(minutes) > 59 || (half && (Number(hours) < 1 || Number(hours) > 12))) return null;
  return { every: (day === "daily" ? "day" : day) as Day | "day" | "weekday", at: `${String(hour).padStart(2, "0")}:${minutes}` };
}

/** "every Monday at 08:00", as the file has it. */
export function sayWhen(when: When): string {
  if (when.every !== "minutes") return `every ${when.every === "day" || when.every === "weekday" ? when.every : when.every[0].toUpperCase() + when.every.slice(1)} at ${when.at}`;
  const [n, unit] = when.minutes % 60 ? [when.minutes, "minute"] : [when.minutes / 60, "hour"];
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

// ---- the file ----

const quoted = (name: string) => `"${name.length > 60 ? `${name.slice(0, 57).trimEnd()}...` : name}"`;
/** One entry: "[name](address)", a bracket in the name with a backslash. */
const APP = /^[-*+]\s+\[((?:\\.|[^\]\\])*)\]\(\s*<?(\S+?)>?\s*\)\s*$/;
const appLine = ({ name, url }: MateFile["apps"][number]) => `- [${name.replace(/[\\[\]]/g, "\\$&")}](${url})`;

/** A mate with every word as the file can hold it. */
function tidied(mate: MateFile): MateFile {
  return {
    name: line(mate.name),
    description: line(mate.description),
    face: id(mate.face),
    color: id(mate.color),
    voice: id(mate.voice),
    ...(mate.picture ? { picture: true } : {}),
    job: block(mate.job),
    knows: mate.knows.map(line).filter(Boolean),
    routines: mate.routines.map(({ name, when, task }) => ({ name: line(name), when, task: block(task) })),
    lessons: mate.lessons.map(({ title, description, body }) => ({ title: line(title), description: line(description), body: block(body) })),
    apps: mate.apps.map(({ name, url }) => ({ name: line(name), url: address(url) })).filter(({ url }) => url),
  };
}

/** The file of a mate. It looks at no limits: `readMateFile` does, before anybody is given it. */
export function writeMateFile(given: MateFile): string {
  const mate = tidied(given);
  const top = (["name", "description", "face", "color", "voice"] as const).filter((key) => mate[key]).map((key) => `${key}: ${written(mate[key])}`);
  if (mate.picture) top.push("picture: own");
  const parts = [["---", "type: mate", ...top, "---"].join("\n")];
  if (mate.job) parts.push(kept(mate.job));
  if (mate.knows.length) parts.push(["## What it knows", ...mate.knows.map((fact) => `- ${fact}`)].join("\n"));
  if (mate.routines.length) {
    const task = (text: string) => kept(text).split("\n").map((l) => (l ? `  ${l}` : "")).join("\n");
    parts.push(["## Routines", ...mate.routines.map((r) => `- ${r.name}: ${sayWhen(r.when)}\n${task(r.task)}`)].join("\n"));
  }
  if (mate.lessons.length) {
    // A lesson without a description whose text begins with a quote says so, or the quote would be taken for one.
    const about = ({ description, body }: MateFile["lessons"][number]) => (description ? `\n> ${description}` : body.startsWith(">") ? "\n>" : "");
    parts.push(["## Lessons", ...mate.lessons.map((l) => `### ${l.title}${about(l)}\n\n${kept(l.body, /^#{2,3}(?:\s|$)/)}`)].join("\n\n").replace("\n\n", "\n"));
  }
  if (mate.apps.length) parts.push(["## Apps", ...mate.apps.map(appLine)].join("\n"));
  return `${parts.join("\n\n")}\n`;
}

/** What a file says, however a person changed it, or an Error with a sentence for them. */
export const readMateFile = (given: string): MateFile => checked(openMateFile(given));

/** The same with nothing refused for its length or for what is missing, for whoever is about to change it. */
export function openMateFile(given: string): MateFile {
  if (given.length > FILE_MAX) throw new Error(`The file has ${count(given.length)} characters. At most ${count(FILE_MAX)} can be shared.`);
  let lines = block(given).split("\n");
  let top = new Map<string, string>();
  if (/^---\s*$/.test(lines[0])) {
    const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
    if (end < 0) throw new Error('The top of the file has no end: put a line with "---" under it.');
    top = readTop(lines.slice(1, end));
    lines = lines.slice(end + 1);
  }
  const type = top.get("type");
  if (type && type.toLowerCase() !== "mate") throw new Error(`This is the file of a ${type}, not of a mate.`);
  let name = top.get("name") ?? "";
  if (!name) {
    // Without one at its top, its first heading is the name.
    const first = lines.findIndex((l) => l.trim());
    const heading = /^#\s+(.+)$/.exec(lines[first] ?? "");
    if (heading) {
      name = heading[1];
      lines = lines.slice(first + 1);
    }
  }

  const inside = inCode(lines);
  const mate: MateFile = { name, description: top.get("description") ?? "", face: top.get("face") ?? "", color: top.get("color") ?? "", voice: top.get("voice") ?? "", ...(isOwn(top) ? { picture: true as const } : {}), job: "", knows: [], routines: [], lessons: [], apps: [] };
  const job: string[] = [], beside: string[] = [];
  const tasks: string[][] = [], lessons: { title: string; lines: string[] }[] = [];
  let at: Section | null = null, newFact = true;
  lines.forEach((l, i) => {
    const section = inside[i] ? null : SECTION.exec(l);
    if (section) {
      at = section[1].toLowerCase() as Section;
      newFact = true;
      return;
    }
    if (!inside[i] && HEADING.test(l) && at) {
      at = null;
      while (job.length && !job.at(-1)!.trim()) job.pop();
      job.push("");
    }
    if (at === null) job.push(freed(l));
    else if (at === "what it knows") {
      // A line that is set in goes on with the fact above it.
      if (!l.trim()) newFact = true;
      else if (!newFact && /^\s/.test(l) && !BULLET.test(l.trim())) mate.knows[mate.knows.length - 1] += ` ${l.trim()}`;
      else {
        mate.knows.push(l.trim().replace(BULLET, "").replace(/^[-*+]$/, ""));
        newFact = false;
      }
    } else if (at === "routines") {
      if (!inside[i] && BULLET.test(l)) {
        const routine = ROUTINE.exec(l), when = routine && whenOf(routine[2]);
        if (!when) throw new Error(`When does the routine ${quoted(line(l.replace(BULLET, "")))} run? Write it like "- Weekly plan: every Monday at 08:00".`);
        mate.routines.push({ name: routine![1], when, task: "" });
        tasks.push([]);
      } else if (tasks.length) tasks[tasks.length - 1].push(freed(l.replace(/^(?: {1,2}|\t)/, "")));
      else beside.push(freed(l));
    } else if (at === "lessons") {
      const lesson = inside[i] ? null : LESSON.exec(l);
      if (lesson) lessons.push({ title: lesson[1] ?? "", lines: [] });
      else (lessons.at(-1)?.lines ?? beside).push(l);
    } else {
      const app = APP.exec(l), url = app && address(app[2]);
      if (app && !url) throw new Error(`The address of the app ${quoted(line(app[1]))} has to begin with https://.`);
      if (app && url) mate.apps.push({ name: app[1].replace(/\\(.)/g, "$1"), url });
      else beside.push(freed(l));
    }
  });
  tasks.forEach((task, i) => (mate.routines[i].task = task.join("\n")));
  for (const { title, lines: text } of lessons) {
    while (text.length && !text[0].trim()) text.shift();
    const about: string[] = [];
    while (/^>/.test(text[0] ?? "")) about.push(text.shift()!.replace(/^>\s?/, ""));
    mate.lessons.push({ title, description: about.join(" "), body: text.map(freed).join("\n") });
  }
  mate.job = [block(job.join("\n")), block(beside.join("\n"))].filter(Boolean).join("\n\n");
  return tidied(mate);
}

/** What is refused, and why. */
function checked(mate: MateFile): MateFile {
  const no = (why: string): never => {
    throw new Error(why);
  };
  const most = (what: string, text: string, max: number) => text.length > max && no(`${what} has ${count(text.length)} characters. At most ${count(max)} fit.`);
  const few = (what: string, list: unknown[], max: number) => list.length > max && no(`There are ${list.length} ${what}. At most ${max} fit in one file.`);
  if (!mate.name) no("The mate has no name.");
  most("The name", mate.name, NAME_MAX);
  most("The description", mate.description, DESCRIPTION_MAX);
  if (!mate.job) no("The mate has no job: write what it does under the top of the file.");
  const job = jobOf(mate).length;
  if (job > JOB_MAX) no(`The job${mate.knows.length ? " with what it knows" : ""} has ${count(job)} characters. At most ${count(JOB_MAX)} fit.`);
  few("routines", mate.routines, ROUTINES_MAX);
  for (const { name, when, task } of mate.routines) {
    most(`The name of the routine ${quoted(name)}`, name, ROUTINE_NAME_MAX);
    if (!task) no(`The routine ${quoted(name)} does not say what to do. Write it on the line under it.`);
    most(`The routine ${quoted(name)}`, task, TASK_MAX);
    if (when.every === "minutes" && (when.minutes < MINUTES_MIN || when.minutes > MINUTES_MAX)) no(`The routine ${quoted(name)} can run every ${MINUTES_MIN} minutes at most, and every 31 days at least.`);
  }
  few("lessons", mate.lessons, LESSONS_MAX);
  for (const { title, description, body } of mate.lessons) {
    if (!title) no("A lesson has no title.");
    most(`The title of the lesson ${quoted(title)}`, title, LESSON_TITLE_MAX);
    most(`The description of the lesson ${quoted(title)}`, description, LESSON_DESCRIPTION_MAX);
    if (!body) no(`The lesson ${quoted(title)} is empty.`);
    most(`The lesson ${quoted(title)}`, body, LESSON_MAX);
  }
  few("apps", mate.apps, APPS_MAX);
  return mate;
}

// ---- the job a mate is given ----

/** What the new mate is told: its job, with what it knows and its apps under it, where its owner can change them. */
export function jobOf({ job, knows, apps }: Pick<MateFile, "job" | "knows" | "apps">): string {
  return [job, ...(knows.length ? [["## What it knows", ...knows.map((fact) => `- ${fact}`)].join("\n")] : []), ...(apps.length ? [["## Apps", ...apps.map(appLine)].join("\n")] : [])].join("\n\n");
}

/** The way back: a job that ends the way `jobOf` ends one, in its parts. Any other is all job. */
export function partsOfJob(text: string): Pick<MateFile, "job" | "knows" | "apps"> {
  const lines = block(text).split("\n");
  /** The entries at the end that stand under this heading, taken off. */
  const taken = (heading: string, fits: RegExp): string[] => {
    let from = lines.length;
    while (from > 0 && fits.test(lines[from - 1])) from--;
    if (from === lines.length || lines[from - 1] !== heading || (from > 1 && lines[from - 2])) return [];
    const entries = lines.splice(from - 1).slice(1);
    while (lines.length && !lines.at(-1)) lines.pop();
    return entries;
  };
  const apps = taken("## Apps", APP).map((l) => APP.exec(l)!).map(([, name, url]) => ({ name: name.replace(/\\(.)/g, "$1"), url }));
  const knows = taken("## What it knows", /^- \S/).map((l) => l.slice(2));
  return { job: lines.join("\n"), knows, apps };
}
