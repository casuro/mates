// New secrets being typed on an app's Secrets page, several at once, kept
// apart from React so tests can call them directly
// (tests/micro-apps-pages.test.mjs). The server checks every name again;
// here they only stop Save from sending what would be refused.

import { normalizeSecretName, secretNameProblem, type AppSpace } from "./logic";

/** The spaces a new secret can have a value in, in the order they are saved. */
const SPACES: readonly AppSpace[] = ["preview", "live"];

/** One new secret as typed: its name, and a value for either space or both. */
export interface SecretDraft {
  id: string;
  name: string;
  values: Record<AppSpace, string>;
  /**
   * Its name already has a row because part of it was saved before another
   * part failed: what is left only adds values to that key.
   */
  existing?: boolean;
}

/** A line of a pasted .env: a name and its value. */
export interface EnvEntry {
  name: string;
  value: string;
}

/**
 * The NAME=value lines in pasted text, as a .env file writes them: blank
 * lines and comments are skipped, as are lines with no "="; an "export "
 * in front is dropped; a value in matching quotes loses them; an unquoted
 * value ends at a " #" comment.
 */
export function parseEnvText(text: string): EnvEntry[] {
  const entries: EnvEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at <= 0) continue;
    const name = line.slice(0, at).replace(/^export\s+/, "").trim();
    if (!name) continue;
    entries.push({ name, value: envValue(line.slice(at + 1).trim()) });
  }
  return entries;
}

/** A .env value without its quotes or a trailing comment. */
function envValue(raw: string): string {
  const quote = raw[0];
  if ((quote === '"' || quote === "'" || quote === "`") && raw.length > 1) {
    const end = raw.indexOf(quote, 1);
    if (end > 0) return raw.slice(1, end);
  }
  const comment = raw.search(/\s#/);
  return (comment < 0 ? raw : raw.slice(0, comment)).trim();
}

/**
 * What is wrong with each draft, in the drafts' order, or null for one that
 * can be saved: its name, a name that already has a row, a name another
 * draft above it already uses, or no value in either space.
 */
export function draftProblems(drafts: SecretDraft[], taken: readonly string[]): (string | null)[] {
  const seen = new Set<string>();
  return drafts.map((draft) => {
    const name = normalizeSecretName(draft.name);
    const problem =
      secretNameProblem(name) ??
      (!draft.existing && taken.includes(name) ? `${name} is already in the list.` : null) ??
      (seen.has(name) ? `${name} is in the list twice.` : null) ??
      (SPACES.every((space) => draft.values[space] === "") ? "Give it a value." : null);
    seen.add(name);
    return problem;
  });
}

/** One setSecret call a draft needs: a space it has a value in. */
export interface DraftSave {
  id: string;
  name: string;
  space: AppSpace;
  value: string;
}

/** Every value of every draft, one save per space, names as they are stored. */
export function draftSaves(drafts: SecretDraft[]): DraftSave[] {
  return drafts.flatMap((draft) =>
    SPACES.filter((space) => draft.values[space] !== "").map((space) => ({
      id: draft.id,
      name: normalizeSecretName(draft.name),
      space,
      value: draft.values[space],
    })),
  );
}

/**
 * After the saves: the drafts still to save (only the values that failed,
 * a draft part of which was saved marked as existing) and, for the owner,
 * what was saved and what was not. A key saved in one space and not the
 * other is named with its space on each side.
 */
export function settleDrafts(
  drafts: SecretDraft[],
  outcomes: { id: string; space: AppSpace; ok: boolean }[],
): { left: SecretDraft[]; saved: string[]; failed: string[] } {
  const left: SecretDraft[] = [];
  const saved: string[] = [];
  const failed: string[] = [];
  for (const draft of drafts) {
    const name = normalizeSecretName(draft.name);
    const mine = outcomes.filter((o) => o.id === draft.id);
    const bad = mine.filter((o) => !o.ok);
    const good = mine.filter((o) => o.ok);
    if (bad.length === 0) {
      if (good.length > 0) saved.push(name);
      continue;
    }
    const partly = good.length > 0;
    if (partly) {
      saved.push(...good.map((o) => `${name} (${o.space})`));
      failed.push(...bad.map((o) => `${name} (${o.space})`));
    } else {
      failed.push(name);
    }
    const values: Record<AppSpace, string> = { preview: "", live: "" };
    for (const o of bad) values[o.space] = draft.values[o.space];
    left.push({ ...draft, name, values, existing: draft.existing || partly });
  }
  return { left, saved, failed };
}

/** A list of names as a sentence: "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What a Save did, in one line for a toast. */
export function saveSummary(saved: string[], failed: string[]): string {
  if (failed.length === 0) return saved.length === 1 ? `${saved[0]} saved` : `${saved.length} secrets saved`;
  const notSaved = `Not saved: ${listed(failed)}.`;
  return saved.length === 0 ? notSaved : `Saved ${listed(saved)}. ${notSaved}`;
}

/** An empty draft. */
export function emptyDraft(id: string): SecretDraft {
  return { id, name: "", values: { preview: "", live: "" } };
}

/**
 * The drafts after Add secret is pressed: one more empty row below the
 * others, however many are open already. Nothing open means the first.
 */
export function addDraft(drafts: SecretDraft[] | null, id: string): SecretDraft[] {
  return [...(drafts ?? []), emptyDraft(id)];
}

/**
 * The drafts after a .env is pasted into one draft's name: that draft takes
 * the first line (its value goes to Preview, and a value already typed
 * there stays when the line has none), and each other line becomes a new
 * draft right below it, its value in Preview.
 */
export function pasteIntoDraft(
  drafts: SecretDraft[],
  id: string,
  entries: EnvEntry[],
  newId: () => string,
): SecretDraft[] {
  const at = drafts.findIndex((d) => d.id === id);
  if (at < 0 || entries.length === 0) return drafts;
  const [first, ...rest] = entries;
  const target = drafts[at];
  const replaced: SecretDraft = {
    ...target,
    name: first.name,
    values: { ...target.values, preview: first.value || target.values.preview },
  };
  const added = rest.map((entry) => ({ ...emptyDraft(newId()), name: entry.name, values: { preview: entry.value, live: "" } }));
  return [...drafts.slice(0, at), replaced, ...added, ...drafts.slice(at + 1)];
}
