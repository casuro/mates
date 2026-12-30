import type { Can, Item, Mate, PlanUsage, State } from "../types";

// The people, the mates and the work in the scenes of the first start. None of it is real, and every number has 555 in it.

const CAN: Can = { agents: false, models: true, browser: false, computer: true, phone: true, notes: false, files: false, writeRoutines: false, clearChat: false, known: false, approvals: [] };
const start = Date.now(), MIN = 60_000;

export const mate = (id: string, name: string, face: string, more: Partial<Mate> = {}): Mate => ({
  id: `scene-${id}`, home: "cloud", host: "cloud", sides: ["cloud"], removes: ["cloud"], can: CAN, name, face, job: "", agent: "claude", template: null,
  createdAt: start, status: "idle", doing: null, since: null, unread: false, model: "casuro/auto", ...more,
});
/** Something said or done. `ago`: minutes before the app was opened, so an order for things on the same minute. */
export const item = (id: string, kind: Item["kind"], text: string, ago = 0, more: Partial<Item> = {}): Item => ({ id: `scene-${id}`, at: start - ago * MIN, kind, text, ...more });

/** The three there are in every scene, and nobody else. */
export const ADA = mate("ada", "Ada", "penguin:blue"), THEO = mate("theo", "Theo", "elephant:green"), IVY = mate("ivy", "Ivy", "red-panda:orange");
export const MATES = [ADA, THEO, IVY];
/** What the sidebar says of them. */
export const LAST: Record<string, Item> = {
  [ADA.id]: item("l1", "mate", "December is closed.", 95), [THEO.id]: item("l2", "mate", "The boxes come on Monday.", 42),
  [IVY.id]: item("l3", "mate", "Moved it to Thursday at 10.", 18),
};

/** What the app knows, as far as the window shows it. */
export const STATE: State = {
  mates: MATES, needs: [], agents: null, agentModels: { claude: { models: [] }, codex: { models: [] } },
  cloud: {
    link: "ready", models: [{ id: "casuro/auto", name: "Mates Auto", provider: "casuro" }],
    account: { name: "Priya Nair", email: "priya@fernandpine.example", picture: null, workspace: "Fern & Pine", workspacePicture: null, workspaces: [{ id: "scene", name: "Fern & Pine" }], workspaceId: "scene", credits: null, blocked: null, callsOff: null },
  },
  apps: [], projects: null, outside: null,
};
export const USAGE: PlanUsage[] = [{ id: "claude", name: "Claude", plan: "Max", at: start, main: 0, windows: [{ label: "Weekly", used: 34, resetsAt: start + 7000 * MIN }] }, { id: "codex", name: "ChatGPT", plan: "Plus", at: start, main: 0, windows: [{ label: "Weekly", used: 12, resetsAt: start + 3000 * MIN }] }];
/** The same with one mate as it is now. */
export const withMate = (one: Mate, state = STATE): State => ({ ...state, mates: state.mates.map((m) => (m.id === one.id ? one : m)) });
