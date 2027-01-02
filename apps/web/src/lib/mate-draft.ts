// The copy of a mate its owner is about to share, as they see and change it
// (the web app's components/mates/share-mate.tsx, the Mac app's ShareMate.tsx):
// plain fields, with the routines' times in words. Only `finished` makes the
// file again, which is what goes out.
import { openMateFile, readMateFile, sayWhen, whenOf, writeMateFile, type MateFile } from "./mate-file";

export const PARTS = ["knows", "routines", "lessons", "apps"] as const;
export type Part = (typeof PARTS)[number];
export type Entry = Record<string, string>;
export interface Field {
  key: string;
  label: string;
  /** Of more than one line. */
  long?: true;
  hint?: string;
}
export const PART: Record<Part, { title: string; /** One of it. */ one: string; fields: Field[] }> = {
  knows: { title: "What it knows", one: "fact", fields: [{ key: "text", label: "Fact" }] },
  routines: { title: "Routines", one: "routine", fields: [{ key: "name", label: "Name" }, { key: "when", label: "When", hint: "Every Monday at 08:00" }, { key: "task", label: "What to do", long: true }] },
  lessons: { title: "Lessons", one: "lesson", fields: [{ key: "title", label: "Title" }, { key: "description", label: "Description" }, { key: "body", label: "Steps", long: true }] },
  apps: { title: "Apps", one: "app", fields: [{ key: "name", label: "Name" }, { key: "url", label: "Address", hint: "https://" }] },
};
/** The mate's own words, on the page of its job. */
export const ABOUT = [{ key: "name", label: "Name" }, { key: "description", label: "Description" }, { key: "job", label: "Job", long: true }] as const satisfies readonly Field[];

export interface Draft {
  name: string;
  description: string;
  job: string;
  look: Pick<MateFile, "face" | "voice" | "picture">;
  parts: Record<Part, Entry[]>;
  /** The parts that stay here, with what is in them. */
  off: Part[];
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const entriesOf = ({ knows, routines, lessons, apps }: MateFile): Draft["parts"] => ({
  knows: knows.map((text) => ({ text })),
  routines: routines.map(({ name, when, task }) => ({ name, when: upper(sayWhen(when)), task })),
  lessons: lessons.map((lesson) => ({ ...lesson })),
  apps: apps.map((app) => ({ ...app })),
});

/** What to begin with. A part of the mate as it is `now` that `text` leaves out is there too, switched off. */
export function draftOf(text: string, now = text): Draft {
  const { name, description, job, face, voice, picture, ...rest } = openMateFile(text);
  const parts = entriesOf({ ...rest, name, description, job, face, voice }), has = entriesOf(openMateFile(now));
  const off = PARTS.filter((part) => !parts[part].length && has[part].length);
  for (const part of off) parts[part] = has[part];
  return { name, description, job, look: { face, voice, ...(picture ? { picture } : {}) }, parts, off };
}

/** What a part holds, in one line. */
export function summaryOf(draft: Draft, part: Part): string {
  if (draft.off.includes(part)) return "Not shared";
  const [{ key }] = PART[part].fields;
  return draft.parts[part].map((entry) => entry[key].trim()).filter(Boolean).join(", ") || "None";
}

export const switched = (draft: Draft, part: Part): Draft => ({ ...draft, off: draft.off.includes(part) ? draft.off.filter((p) => p !== part) : [...draft.off, part] });
export const withEntries = (draft: Draft, part: Part, entries: Entry[]): Draft => ({ ...draft, parts: { ...draft.parts, [part]: entries } });
export const emptyEntry = (part: Part): Entry => Object.fromEntries(PART[part].fields.map(({ key }) => [key, ""]));

/** The file with every word of it. Throws, in words for the person, what the server would refuse. */
export function finished(draft: Draft): string {
  const filled = (part: Part) => (draft.off.includes(part) ? [] : draft.parts[part].filter((entry) => Object.values(entry).some((text) => text.trim())));
  if (!draft.job.trim()) throw new Error("Say what the mate does, under Job.");
  const text = writeMateFile({
    name: draft.name,
    description: draft.description,
    job: draft.job,
    color: "",
    ...draft.look,
    knows: filled("knows").map(({ text: fact }) => fact),
    routines: filled("routines").map(({ name, when, task }) => {
      if (!name.trim()) throw new Error("A routine has no name.");
      const at = whenOf(when);
      if (!at) throw new Error(`When does "${name.trim()}" run? Write it like "Every Monday at 08:00".`);
      return { name, when: at, task };
    }),
    lessons: filled("lessons").map(({ title, description, body }) => ({ title, description, body })),
    apps: filled("apps").map(({ name, url }) => {
      if (!name.trim()) throw new Error("An app has no name.");
      if (!URL.canParse(url.trim()) || new URL(url.trim()).protocol !== "https:") throw new Error(`The address of "${name.trim()}" has to begin with https://.`);
      return { name, url };
    }),
  });
  readMateFile(text);
  return text;
}
/** As `finished`, or null while something is missing. */
export function finishedOrNull(draft: Draft): string | null {
  try {
    return finished(draft);
  } catch {
    return null;
  }
}

/** What the message box starts with when the mate is asked to change its copy. */
export const ASK = "Change the copy of you that I share: ";
