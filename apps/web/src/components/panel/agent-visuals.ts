import { Brain } from "@phosphor-icons/react/dist/ssr/Brain";
import { Bug } from "@phosphor-icons/react/dist/ssr/Bug";
import { ChartBar } from "@phosphor-icons/react/dist/ssr/ChartBar";
import { Code } from "@phosphor-icons/react/dist/ssr/Code";
import { Detective } from "@phosphor-icons/react/dist/ssr/Detective";
import { FileMagnifyingGlass } from "@phosphor-icons/react/dist/ssr/FileMagnifyingGlass";
import { Hammer } from "@phosphor-icons/react/dist/ssr/Hammer";
import { Lightbulb } from "@phosphor-icons/react/dist/ssr/Lightbulb";
import { Palette } from "@phosphor-icons/react/dist/ssr/Palette";
import { Robot } from "@phosphor-icons/react/dist/ssr/Robot";
import { Scales } from "@phosphor-icons/react/dist/ssr/Scales";
import { ShieldStar } from "@phosphor-icons/react/dist/ssr/ShieldStar";
import { Waveform } from "@phosphor-icons/react/dist/ssr/Waveform";
import { Wrench } from "@phosphor-icons/react/dist/ssr/Wrench";
import { getCatalogModel } from "../../../convex/lib/ai/catalog";

// Shared vocabulary for agent profile cards: the provider logos, the name
// a model goes by, and the curated icon and color choices for custom
// agents, so every agent reads as one system.

// Reasoning effort options (convex/lib/builderPanel.ts THINKING_LEVELS).
// How long an agent thinks: shared with the iPhone app's model sheet
// (lib/mate-chat/thinking), exported from here as before.
export { THINKING_OPTIONS, type ThinkingOption } from "@/lib/mate-chat/thinking";

export const PROVIDER_LABELS: Record<string, string> = {
  // Mates Auto: a choice of model per turn rather than a model (convex/lib/ai/routing.ts).
  casuro: "Mates",
  "z-ai": "Z.ai",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  "x-ai": "xAI",
  moonshotai: "Moonshot",
  qwen: "Qwen",
  meta: "Meta",
  inception: "Inception",
  // Every mark under public/providers belongs here: a model enabled from
  // the wider registry (an organization's DeepSeek) wears its provider's
  // mark in every picker, and a provider without a mark falls back to the
  // robot glyph rather than a broken image.
  deepseek: "DeepSeek",
  mistralai: "Mistral",
  amazon: "Amazon",
  stepfun: "StepFun",
  xiaomi: "Xiaomi",
  inclusionai: "inclusionAI",
  minimax: "MiniMax",
  upstage: "Upstage",
  nvidia: "NVIDIA",
  cohere: "Cohere",
  liquid: "Liquid AI",
  tencent: "Tencent",
  thinkingmachines: "Thinking Machines",
  kt: "KT",
};

export const ICON_CHOICES: Record<string, typeof Robot> = {
  robot: Robot,
  brain: Brain,
  detective: Detective,
  scales: Scales,
  shield: ShieldStar,
  code: Code,
  chart: ChartBar,
  palette: Palette,
  lightbulb: Lightbulb,
  bug: Bug,
  magnifier: FileMagnifyingGlass,
  waveform: Waveform,
  hammer: Hammer,
  wrench: Wrench,
};

// `ink` is the colour as a hex, for a mention's words and what an agent
// stands on (ui/mate-mascot); the 500 shade of each hue.
export const COLOR_CHOICES: Record<
  string,
  { bg: string; fg: string; dot: string; ink: string }
> = {
  slate: { bg: "bg-casuro-muted", fg: "text-casuro-dark/70", dot: "bg-casuro-dark/35", ink: "#64748b" },
  violet: { bg: "bg-violet-100 dark:bg-violet-900/40", fg: "text-violet-600 dark:text-violet-400", dot: "bg-violet-400", ink: "#8b5cf6" },
  indigo: { bg: "bg-indigo-100 dark:bg-indigo-900/40", fg: "text-indigo-600 dark:text-indigo-400", dot: "bg-indigo-400", ink: "#6366f1" },
  sky: { bg: "bg-sky-100 dark:bg-sky-900/40", fg: "text-sky-600 dark:text-sky-400", dot: "bg-sky-400", ink: "#0ea5e9" },
  emerald: { bg: "bg-emerald-100 dark:bg-emerald-900/40", fg: "text-emerald-600 dark:text-emerald-400", dot: "bg-emerald-400", ink: "#10b981" },
  amber: { bg: "bg-amber-100 dark:bg-amber-900/40", fg: "text-amber-600 dark:text-amber-400", dot: "bg-amber-400", ink: "#f59e0b" },
  orange: { bg: "bg-orange-100 dark:bg-orange-900/40", fg: "text-orange-600 dark:text-orange-400", dot: "bg-orange-400", ink: "#f97316" },
  rose: { bg: "bg-rose-100 dark:bg-rose-900/40", fg: "text-rose-600 dark:text-rose-400", dot: "bg-rose-400", ink: "#f43f5e" },
};

export function customAgentVisual(icon?: string | null, color?: string | null) {
  const c = COLOR_CHOICES[color ?? ""] ?? COLOR_CHOICES.slate;
  return { icon: ICON_CHOICES[icon ?? ""] ?? Robot, bg: c.bg, fg: c.fg, ink: c.ink };
}

/** The mark shown beside a model: the provider's logo, or Casuro's own for Mates Auto. */
export function providerLogo(provider: string): string {
  return provider === "casuro" ? "/casuro-fav.svg" : `/providers/${provider}.svg`;
}

export function providerOf(model: string | null | undefined): string | null {
  const prefix = model?.split("/")[0] ?? null;
  return prefix && PROVIDER_LABELS[prefix] ? prefix : null;
}

/**
 * What a model is called, where only its id is in hand: the catalog's name
 * for it. A model an organization enabled from the wider registry is not in
 * the catalog; the organization's own list names those (describeModel in
 * components/ai/model-select.tsx), and here the id stands in.
 */
export function modelLabel(model: string): string {
  return getCatalogModel(model)?.label ?? model;
}

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}
