import type { FlueConversationMessage } from "@flue/sdk";

// What the builder asks its owner while it works (its ask_owner tool,
// apps/agents/flue micro-app-builder.ts), read from the conversation: the
// questions of the latest ask, and whether anything the owner said has
// come after it. Drawn by builder-questions.tsx.

export const ASK_TOOL = "ask_owner";

export interface AskOption {
  label: string;
  hint?: string;
  /** A palette to show beside the label: CSS hex colours. */
  colors?: string[];
}
export interface AskQuestion {
  question: string;
  options: AskOption[];
}
export interface OpenAsk {
  id: string;
  questions: AskQuestion[];
}

const HEX = /^#[0-9a-fA-F]{3,8}$/;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** The questions of one ask_owner call, kept only where they are well formed. */
export function askQuestions(input: unknown): AskQuestion[] {
  const list = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) return [];
  const out: AskQuestion[] = [];
  for (const item of list.slice(0, 3)) {
    const question = text((item as { question?: unknown } | null)?.question, 200);
    const raw = (item as { options?: unknown } | null)?.options;
    if (!question || !Array.isArray(raw)) continue;
    const options: AskOption[] = [];
    for (const option of raw.slice(0, 4)) {
      const label = text((option as { label?: unknown } | null)?.label, 60);
      if (!label) continue;
      const hint = text((option as { hint?: unknown } | null)?.hint, 120);
      const colors = (option as { colors?: unknown } | null)?.colors;
      options.push({
        label,
        ...(hint ? { hint } : {}),
        ...(Array.isArray(colors)
          ? { colors: colors.filter((c): c is string => typeof c === "string" && HEX.test(c)).slice(0, 5) }
          : {}),
      });
    }
    if (options.length >= 2) out.push({ question, options });
  }
  return out;
}

function isPersonsMessage(message: FlueConversationMessage): boolean {
  if (message.role !== "user") return false;
  const first = message.parts.find((part) => part.type === "text");
  // The builder's own pictures come back as a user message (see isDesignReview).
  return !(first?.type === "text" && first.text.trimStart().startsWith("[Design review]"));
}

/**
 * The builder's latest questions, while they are still open: nothing the
 * owner said has come after them. Flue lists a message that joined a reply
 * under way after that reply, so an answer given mid-build closes them too.
 */
export function openAsk(messages: FlueConversationMessage[]): OpenAsk | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (isPersonsMessage(message)) return null;
    if (message.role !== "assistant") continue;
    for (let p = message.parts.length - 1; p >= 0; p--) {
      const part = message.parts[p];
      if (part.type !== "dynamic-tool" || part.toolName !== ASK_TOOL) continue;
      const questions = askQuestions(part.input);
      return questions.length > 0 ? { id: part.toolCallId, questions } : null;
    }
  }
  return null;
}

/** The message a set of picks is sent as: one line a question, in the builder's own words. */
export function answerText(questions: AskQuestion[], picks: Record<number, string>): string {
  return questions
    .map((q, i) => (picks[i] ? `${q.question} ${picks[i]}` : ""))
    .filter(Boolean)
    .join("\n");
}
