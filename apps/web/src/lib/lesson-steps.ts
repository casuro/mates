// The steps of a lesson as the Mac app finds them in its Markdown (stepsOf in
// apps/desktop/electron/lessons.cjs), in plain words and without what stands
// under each: that is for Wingmate. tests/lessons.test.mjs compares the two.

const STEP_MAX = 300;
/** The Mac app's, too. */
export const STEPS_MAX = 30;

const line = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
const SIGNS: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** Words as they are read, without the marks of Markdown. */
const plain = (text: string) =>
  line(
    text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<(https?:[^>\s]+)>/g, "$1")
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, "$1")
      .replace(/(?<!\w)_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, "$1")
      .replace(/`+([^`]+)`+/g, "$1")
      .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, name: string) => SIGNS[name])
      .replace(/\\([\\`*_{}[\]()#+.!<>-])/g, "$1"),
  );
const START = /^\s*(?:>\s?)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,9}[.)]\s+)?/;
const RULE = /^\s*(?:```|~~~|(?:[-*_]\s*){3,}$)/;

/** The lines that begin a part, none of them inside a block of code. */
function begun(lines: string[], begins: (l: string) => boolean): string[] {
  const found: string[] = [];
  let code = false;
  for (const l of lines) {
    if (!code && begins(l)) found.push(l);
    if (/^\s*(?:```|~~~)/.test(l)) code = !code;
  }
  return found;
}

export function lessonSteps(body: string): string[] {
  const lines = body.split(/\r?\n/);
  let found = begun(lines, (l) => /^ {0,1}\d{1,9}[.)]\s+\S/.test(l));
  if (!found.length) found = ["# ", "## ", "### ", "#### "].map((mark) => begun(lines, (l) => l.startsWith(mark))).find((parts) => parts.length > 1) ?? [];
  if (!found.length) found = begun(lines, (l) => /^[-*+]\s+\S/.test(l));
  if (!found.length) {
    found = body
      .split(/\r?\n\s*\r?\n/)
      .filter((block) => block.trim() && !block.startsWith("#"))
      .map((block) => block.trim().split(/\r?\n/)[0]);
  }
  return found
    .filter((l) => !RULE.test(l))
    .map((l) => plain(l.replace(START, "")))
    .filter(Boolean)
    .map((step) => (step.length > STEP_MAX ? `${step.slice(0, STEP_MAX - 3).trimEnd()}...` : step));
}

/** Why a text is not taught, or null when it is. */
export function stepsRefusal(body: string): string | null {
  const { length } = lessonSteps(body);
  if (!length) return "A lesson has at least one step.";
  return length > STEPS_MAX ? `A lesson has at most ${STEPS_MAX} steps. This one has ${length}.` : null;
}
