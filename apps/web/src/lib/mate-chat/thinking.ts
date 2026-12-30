// How long an agent thinks before it acts, as its owner sets it. Pure, and
// shared with the iPhone app (README.md in this folder).

export const THINKING_OPTIONS = [
  { id: "off", label: "Off", hint: "No extended thinking" },
  { id: "minimal", label: "Minimal", hint: "A glance before acting" },
  { id: "low", label: "Low", hint: "Short planning passes (default)" },
  { id: "medium", label: "Medium", hint: "The model's own default" },
  { id: "high", label: "High", hint: "Long deliberation; slow on reasoning models" },
] as const;
export type ThinkingOption = (typeof THINKING_OPTIONS)[number]["id"];
