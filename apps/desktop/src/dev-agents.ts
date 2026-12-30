import type { AgentsSettings, OutsideKind, SettingsApi } from "./types";

// Sample data for Settings > Agents: a Grok Bot and Muse, or &agents=all | none | old (a server without them). One that is connected
// here calls after a while, as if its steps had been done; Dots signs in first.

const q = new URLSearchParams(location.search).get("agents"), MIN = 60_000, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Agent = AgentsSettings["agents"][number];
const NAMES: Record<OutsideKind, string> = { grok_bot: "Grok Bot", muse: "Muse", dots: "Dots" }, CODE = "sample-code-7Qm2xVd9LkT4wZ";
const agent = (kind: OutsideKind, id: string, more: Partial<Agent>): Agent => ({ id, name: NAMES[kind], kind, on: true, asks: true, seenAt: null, watching: false, tasks: 0, ...more });
let agents: Agent[] = q === "none" ? [] : [agent("grok_bot", "a1", { seenAt: Date.now() - 2 * MIN, tasks: 3 }), agent("muse", "a2", { seenAt: Date.now() - 40 * MIN, tasks: 5 }), ...(q === "all" ? [agent("dots", "a3", { seenAt: Date.now() - 61 * MIN, watching: true, tasks: 1 })] : [])];

export const outsideKinds = (): OutsideKind[] | null => (q === "old" ? null : [...new Set(agents.map((a) => a.kind))]);
export const agentsNow = (): AgentsSettings => ({ url: "https://app.getmates.co/mcp/agents", dotsUrl: "https://app.getmates.co/mcp/dots", agents });
export function agentsApi(said: () => void): Pick<SettingsApi, "connectAgent" | "setAgent" | "newAgentCode" | "removeAgent"> {
  const change = (id: string, to: Partial<Agent>) => { agents = agents.map((a) => (a.id === id ? { ...a, ...to } : a)); said(); };
  const calls = (id: string) => setTimeout(() => change(id, { seenAt: Date.now() }), 12_000);
  return {
    async connectAgent({ kind, webhookUrl }) {
      await wait(300);
      if (webhookUrl && !webhookUrl.startsWith("https://")) throw new Error("The address must start with https://.");
      let name = NAMES[kind];
      for (let n = 2; agents.some((a) => a.name === name); n++) name = `${NAMES[kind]} ${n}`;
      const id = `new-${Date.now()}`;
      agents = [...agents, agent(kind, id, { name })]; said(); calls(id);
      if (kind === "dots") setTimeout(() => change(id, { watching: true }), 18_000);
      return { id, code: kind === "dots" ? null : CODE };
    },
    async setAgent(id, to) { await wait(250); change(id, to); },
    async newAgentCode(id) { await wait(250); calls(id); return { code: CODE, seenBefore: agents.find((a) => a.id === id)?.seenAt ?? null }; },
    async removeAgent(id) { await wait(250); agents = agents.filter((a) => a.id !== id); said(); },
  };
}
