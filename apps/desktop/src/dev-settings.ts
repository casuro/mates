import { agentsApi, agentsNow } from "./dev-agents";
import { adminSettings } from "./dev-settings-admin";
import type { Account, AutoSaved, ModelChoice, ModelRow, ModelsSettings, MyUsageSettings, SettingsApi, SettingsNews, SettingsPageId, Skill, SkillDraft, UsageCall } from "./types";

// Sample data for Settings of Mates Cloud: ?cloud&place=cloud, as an admin, or with &role=member. &settings=empty | slow | refused.
// The six admin pages are in dev-settings-admin.ts, and Agents in dev-agents.ts.

const q = new URLSearchParams(location.search), which = q.get("settings"), empty = which === "empty", DAY = 86_400_000, copy = <T>(x: T): T => structuredClone(x), wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const isAdmin = q.get("role") !== "member";

const midnight = Math.floor(Date.now() / DAY) * DAY, wave = (i: number) => (Math.sin(i * 1.7) + Math.sin(i * 0.61) + 2) / 4;
const usage: MyUsageSettings = {
  used: { credits: empty ? 0 : 37_600, of: q.has("nocap") ? null : 50_000, percent: empty ? 0 : 75, period: { start: midnight - 19 * DAY, end: midnight + 11 * DAY } },
  saved: { usd: empty ? 0 : 41.32, percent: empty ? 0 : 63, actualUsd: empty ? 0 : 24.18, calls: empty ? 0 : 1_842, agents: ([
    ["Claude Duet", "claude-duet", "anthropic", "Claude Opus 5.5", "Duet runs on Claude Opus 5.5 only, with no model choice.", 4, 20, 61.4], ["Dots", null, "openai", "GPT-6 Astra", "Dots runs on GPT-6 Astra, and cannot switch providers.", 10, 50, 148.9],
    ["Muse", "muse", "meta-llama", "Muse Spark 1.3", "Muse launched on Muse Spark 1.3.", 1.25, 4.25, 17.6], ["Grok Bot", "grok-bot", "x-ai", "Grok 4.7", "xAI does not say which model Grok Bot runs on. This is its flagship.", 2, 6, 34.1],
  ] as [string, string | null, string, string, string, number, number, number][]).map(([name, logo, vendor, model, basis, priceIn, priceOut, cost]): AutoSaved["agents"][number] => ({ name, logo, vendor, model, basis, priceIn, priceOut, wouldCostUsd: empty ? null : cost, savedUsd: empty ? null : cost - 24.18 })) },
  days: Array.from({ length: 90 }, (_, i) => ({ at: midnight - (89 - i) * DAY, credits: empty || i % 7 === 5 || i < 12 ? 0 : Math.round(200 + 1900 * wave(i)) })),
  kinds: empty ? [] : ["Mates", "Calls", "Content"],
};
const MODELS_USED: [string, string][] = [["anthropic/claude-opus-5", "anthropic"], ["z-ai/glm-5.3-flash", "z-ai"], ["google/gemini-3.7-flash", "google"], ["openai/gpt-5.6-sol", "openai"]];
const calls: UsageCall[] = empty ? [] : Array.from({ length: 64 }, (_, i) => {
  const kind = i % 9 === 4 ? "Calls" : i % 11 === 6 ? "Content" : "Mates", [model, vendor] = MODELS_USED[(i * 3) % 4], state = i === 0 ? "settling" : i === 7 ? "failed" : "done";
  return { id: `mine-${i}`, at: Date.now() - (i * 71 + 3) * 60_000 * (1 + i / 6), person: null, site: kind === "Calls" ? "Phone call" : kind === "Content" ? "Greeting on Home" : i % 4 === 1 ? "Morning routine" : "Chat", subjectKind: kind === "Content" ? null : "Mate", subject: kind === "Content" ? null : ["Nora", "Theo", "Ivy", "Sam"][i % 4], kind, model, vendor, credits: state === "done" ? Math.round(6 + 340 * wave(i * 2)) : null, state };
});

const row = (id: string, name: string, tier: string, on: boolean, uses: number, priceIn: number, priceOut: number, speed: number | null, intelligence: number | null, input: string[], more: Partial<ModelRow> = {}): ModelRow => ({
  id, name, provider: id.split("/")[0], tier, on, uses, priceIn, priceOut, speed, intelligence, input, output: ["text"], about: `${name} is a sample entry, with a sentence or two on what it is good at and who made it.`,
  context: 1_000_000, maxOutput: 64_000, priceCacheRead: priceIn ? priceIn / 10 : null, coding: intelligence && intelligence - 3, math: intelligence && intelligence + 4, firstToken: speed && 60 / speed, costPerTaskUsd: (priceIn * 12_000 + priceOut * 800) / 1e6, tools: true, reasoning: true, structured: true, ...more,
});
const all = ["text", "image", "file"];
const models: ModelRow[] = [
  row("anthropic/claude-opus-5", "Anthropic: Claude Opus 5", "frontier", true, 2, 5, 25, 62, 58, all), row("openai/gpt-5.6-sol", "OpenAI: GPT-5.6 Sol", "frontier", true, 0, 3, 15, 88, 56, all), row("google/gemini-3.7-pro", "Google: Gemini 3.7 Pro", "frontier", false, 0, 2, 12, 121, 54, [...all, "audio"], { context: 2_000_000 }),
  row("x-ai/grok-4.6", "xAI: Grok 4.6", "frontier", true, 0, 2, 6, 74, 51, ["text", "image"], { context: 256_000 }), row("moonshotai/kimi-k3", "MoonshotAI: Kimi K3", "standard", true, 0, 0.6, 2.5, 96, 47, ["text", "image"], { context: 262_144 }), row("z-ai/glm-5.3-flash", "Z.AI: GLM 5.3 Flash", "economy", true, 1, 0.1, 0.4, 214, 41, ["text"], { context: 204_800 }),
  row("google/gemini-3.7-flash", "Google: Gemini 3.7 Flash", "economy", true, 0, 0.3, 2.5, 238, 40, [...all, "audio"]), row("qwen/qwen-3.8", "Qwen: Qwen 3.8", "standard", false, 0, 0.4, 1.6, 104, 39, ["text"], { context: 131_072 }), row("mistralai/mistral-large-4", "Mistral: Mistral Large 4", "standard", false, 0, 2, 6, 58, 33, ["text", "image"], { context: 256_000 }),
  row("deepseek/deepseek-v4", "DeepSeek: DeepSeek V4", "standard", false, 0, 0.27, 1.1, 41, 38, ["text"], { context: 163_840 }), row("google/gemini-3.7-flash-image", "Google: Gemini 3.7 Flash Image", "standard", true, 0, 0.3, 30, null, null, ["text", "image"], { output: ["text", "image"], coding: null, math: null, reasoning: false, tools: false }),
  row("meta-llama/llama-5-scout-instruct-extended-context", "Meta: Llama 5 Scout Instruct Extended Context", "economy", false, 0, 0, 0, 133, 14, ["text"], { priceCacheRead: null, structured: false, reasoning: false }), row("nvidia/nemotron-4", "NVIDIA: Nemotron 4", "economy", false, 0, 0.05, 0.2, null, 22, ["text"], { context: null, maxOutput: null }),
];
const choice = (m: ModelRow): ModelChoice => ({ id: m.id, name: m.name, provider: m.provider, priceIn: m.priceIn, priceOut: m.priceOut });
const chosen: Record<string, string | null> = { generation: null, drafts: null, greeting: "google/gemini-3.7-flash" };
function modelsNow(): ModelsSettings {
  const on = models.filter((m) => m.on), of = (id: string | null) => { const m = models.find((x) => x.id === id); return m ? choice(m) : null; }, fallback = choice(models[5]);
  const task = (key: string, name: string, about: string, fixed = false) => ({ key, name, about, model: chosen[key] ?? null, runsOn: of(chosen[key] ?? chosen.generation) ?? fallback, choices: on.map(choice), fixed, ignored: null });
  return { canChange: isAdmin, models, work: [{ key: "generation", name: "Content", model: of(chosen.generation), choices: on.map(choice), tasks: [task("drafts", "Drafts of a mate", "Writes a mate's first job description."), task("greeting", "Greeting on Home", "The line at the top of Home.")] }] };
}

let skills: Skill[] = empty ? [] : [
  { ref: "custom:1", own: true, title: "Our support tone", description: "How we write to customers. Use when writing any customer message.", instructions: "# Our support tone\n\nWrite as one person to another.\n\n- Say what happens next, and when\n- Never promise a **refund** before it is approved\n- Sign with your own name\n\n## Prices\n\n| Order | Who says yes |\n|---|---|\n| Under 50 | You |\n| Over 50 | Ask first |", on: true, updatedAt: Date.now() - 3 * DAY },
  { ref: "custom:2", own: true, title: "Wholesale quotes", description: "The price list and the wording of a quote. Use when a shop or a restaurant asks what a standing order costs, before anything is sent.", instructions: "Start from the list, and round to the nearest ten.", on: false, updatedAt: Date.now() - 20 * DAY },
  ...["Research a company", "Plan a trip", "Write a spreadsheet", "Read a long document", "Take notes in a meeting", "Compare prices", "Book a table"].map((title, i): Skill => ({ ref: `builtin:${i}`, own: false, title, description: `Use when someone asks to ${title[0].toLowerCase()}${title.slice(1)}.`, instructions: `# ${title}\n\n1. Ask what matters most, if it is not said\n2. Do the work\n3. Say what was found first, and how sure you are`, on: i !== 3, updatedAt: null })),
];
const fileOf = (s: SkillDraft) => `---\nname: ${s.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}\ntitle: ${s.title}\ndescription: ${s.description}\n---\n\n${s.instructions}\n`;

export function settingsApi(account: Account, changed: () => void): SettingsApi {
  const heard = new Set<(n: SettingsNews) => void>();
  let open: SettingsPageId | null = null;
  const admin = adminSettings(say);
  const pages = { usage: () => (account.workspaceId === "w1" ? usage : { ...usage, used: null, saved: null, days: usage.days.map((d) => ({ ...d, credits: 0 })), kinds: [] }), models: modelsNow, skills: () => ({ canChange: isAdmin, skills }), "outside-agents": agentsNow, ...admin.pages };
  function say(page: SettingsPageId) { if (open === page) { const value = copy(pages[page]()); setTimeout(() => heard.forEach((cb) => cb({ page, value } as SettingsNews)), 60); } }
  const guard = async () => { await wait(which === "slow" ? 3000 : 250); if (which === "refused") throw new Error("Error invoking remote method 'settings': Error: Only organization admins can do this."); };
  return {
    ...admin.api, async renameOrganization(name) { await admin.api.renameOrganization(name); account.workspace = name; account.workspaces.find((w) => w.id === account.workspaceId)!.name = name; changed(); }, ...agentsApi(() => { say("outside-agents"); changed(); }),
    async get(page) { open = page; await guard(); return copy(pages[page]()) as never; },
    async close(page) { if (open === page) open = null; },
    onSettings(cb) { heard.add(cb); return () => { heard.delete(cb); }; },
    async openWeb(page) { console.log("open", `https://app.getmates.co/settings/${page}`); },
    async calls(ask) {
      if (!ask.mine) return admin.api.calls(ask);
      await wait(300);
      const from = Number(ask.cursor ?? 0), list = calls.filter((c) => (!ask.kinds?.length || ask.kinds.includes(c.kind)) && c.at > Date.now() - ask.days * DAY);
      return copy({ rows: list.slice(from, from + 20), cursor: from + 20 < list.length ? String(from + 20) : null });
    },
    async setModel(id, on) { await guard(); const m = models.find((x) => x.id === id)!; if (m.uses && !on) throw new Error("A task runs on this model. Choose another one for it first."); m.on = on; say("models"); },
    async chooseModel(key, id) { await guard(); chosen[key] = id; say("models"); },
    async setSkill(ref, on) { await guard(); skills = skills.map((s) => (s.ref === ref ? { ...s, on } : s)); say("skills"); },
    async saveSkill({ ref, ...s }) { await guard(); if (skills.some((x) => x.title === s.title && x.ref !== ref)) throw new Error("There is already a skill with this name."); skills = ref ? skills.map((x) => (x.ref === ref ? { ...x, ...s, updatedAt: Date.now() } : x)) : [{ ref: `custom:${Date.now()}`, own: true, on: true, updatedAt: Date.now(), ...s }, ...skills]; say("skills"); },
    async archiveSkill(ref) { await guard(); skills = skills.filter((s) => s.ref !== ref); say("skills"); },
    async skillFile(s) { return fileOf(s); },
    async readSkillFile(text) {
      const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.trim());
      if (!m) throw new Error("A SKILL.md begins with its name and description between two lines of ---.");
      const field = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(m[1])?.[1].trim() ?? "";
      return { title: field("title") || field("name"), description: field("description"), instructions: m[2].trim() };
    },
  };
}
