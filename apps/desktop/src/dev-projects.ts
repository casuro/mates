// Projects for dev-api.ts, with cards in every state the board can show. ?projects=none (a server without them) | empty (none made yet) | old (a server without a default one) | broke (every change is refused) | wrong (a board cannot be read)
import type { AssigneeInput } from "./projects/board";
import { BOARD_COLUMNS } from "./projects/board";
import type { BoardPeople, Card, Project, ProjectsApi, Who } from "./types";

const kind = new URLSearchParams(location.search).get("projects"), MIN = 60_000, HOUR = 60 * MIN, now = Date.now();
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export function createProjects({ changed, picture }: { changed: () => void; picture: string | null }) {
  const me: Who = { kind: "user", id: "u1", name: "Lena Brandt", ...(picture ? { imageUrl: picture } : {}) }, omar: Who = { kind: "user", id: "u2", name: "Omar Haddad" };
  const nora: Who = { kind: "mate", id: "nora", name: "Nora", character: "koala" }, theo: Who = { kind: "mate", id: "theo", name: "Theo", character: "elephant" }, grok: Who = { kind: "outside", id: "g1", name: "Grok Bot", agentKind: "grok_bot" }, muse: Who = { kind: "outside", id: "g3", name: "Muse", agentKind: "muse" }, dots: Who = { kind: "outside", id: "g2", name: "Dots", agentKind: "dots" };
  /** Of a kind newer than this app. */
  const newer = { kind: "outside", id: "g4", name: "Scout", agentKind: "scout" } as unknown as Who;
  const people: BoardPeople = { users: [me, omar], mates: [nora, theo], outside: [grok, muse, dots, newer] }, everyone = [...people.users, ...people.mates, ...people.outside];
  let n = 0;
  const project = (id: string, name: string, more: Partial<Project> = {}): Project => ({ _id: id, name, color: "blue", visibility: "team", createdBy: me, createdAt: now - 90 * HOUR, counts: { todo: 0, in_progress: 0, in_review: 0, done: 0 }, needsYou: 0, ...more });
  const card = (projectId: string, column: Card["column"], title: string, creator: Who, ago: number, more: Partial<Card> = {}): Card => ({ _id: `k${++n}`, projectId, column, title, creator, rank: n, createdAt: now - ago * MIN, updatedAt: now - ago * MIN, ...more });
  let projects = kind === "empty" ? [] : [
    project("p-default", "Default", { isDefault: true }), project("p-market", "Spring market"), project("p-site", "New website", { color: "green" }), project("p-hire", "Hire a second baker for the early shift", { color: "yellow", visibility: "me" }), project("p-inbox", "Inbox", { color: "dark", visibility: "me", inbox: true }),
  ];
  if (kind === "old") projects = projects.filter((p) => !p.isDefault);
  if (kind && Number(kind) >= 0) { while (projects.length < Number(kind)) projects.splice(-1, 0, project(`more${projects.length}`, `Project ${projects.length}`)); projects = projects.slice(0, Number(kind)); }
  let cards: Card[] = [
    card("p-default", "todo", "Reorder flour before Friday", nora, 12, { assignee: me }),
    card("p-default", "in_progress", "Compare delivery prices", me, 30, { assignee: nora, work: { state: "working", startedAt: now - 4 * MIN, chat: { mateId: "nora" } } }),
    card("p-market", "todo", "Order 200 paper bags with the new logo", me, 300, { assignee: omar, notes: "The brown ones, with handles.\nSame printer as last year." }),
    card("p-market", "todo", "Compare three card readers and their fees", nora, 42, { assignee: muse, work: { state: "sent", chat: { mateId: "nora" } } }),
    card("p-market", "todo", "Book the van for Saturday", me, 1500, { assignee: theo, work: { state: "failed", startedAt: now - 1490 * MIN, endedAt: now - 1480 * MIN, reason: "The rental page asked for a driving licence number.", chat: { mateId: "theo" } } }),
    card("p-market", "todo", "Sketch three stall signs", nora, 5, { assignee: dots, work: { state: "sent", chat: { mateId: "nora" } } }),
    card("p-market", "todo", "Ask the florist about table wreaths", omar, 2900),
    card("p-market", "in_progress", "Find a pitch at the harbour market in February", nora, 18, { assignee: grok, work: { state: "working", startedAt: now - 7 * MIN, chat: { mateId: "nora" } } }),
    card("p-market", "in_progress", "Write the price list", me, 1700, { assignee: me }),
    card("p-market", "in_review", "Reply to Willow Hall about the cake for forty people", me, 64, { assignee: nora, needsYou: true, notes: "Use last week's price.", work: { state: "needs_you", startedAt: now - 60 * MIN, question: "They also want candles. Shall I add them for $12?", chat: { mateId: "nora" } } }),
    card("p-market", "in_review", "Poster for the stall window", omar, 400, { assignee: me }),
    card("p-market", "done", "List every market within an hour's drive", me, 3000, { assignee: grok, work: { state: "done", startedAt: now - 2990 * MIN, endedAt: now - 2950 * MIN, result: "Four markets take new stalls this spring:\n\n- **Harbour market**, Saturdays, $45 a pitch\n- **Old Town square**, first Sunday, $60\n- **Mill Lane**, Fridays, $30\n- **Riverside**, twice a month, $55", chat: { mateId: "nora" } } }),
    card("p-market", "done", "Renew the food licence", omar, 5200, { assignee: omar }),
    card("p-inbox", "todo", "Look up opening hours over New Year", nora, 9, { needsYou: true, assignee: grok, work: { state: "waiting_ok", approvalId: "ok1", chat: { mateId: "nora" } } }),
  ];
  const listeners = new Set<Parameters<ProjectsApi["onBoard"]>[0]>(), of = (id: string) => copy(cards.filter((c) => c.projectId === id));
  const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const find = (id: string) => { const c = cards.find((x) => x._id === id); if (!c) throw new Error("This card is gone."); return c; };
  const ends = (lane: Card["column"], id: string) => cards.filter((c) => c.projectId === id && c.column === lane).map((c) => c.rank);
  function said(...ids: string[]) { for (const id of ids) listeners.forEach((l) => l(id, of(id))); changed(); }
  const change = async () => { await wait(); if (kind === "broke") throw new Error("That could not be saved. Try again."); };
  const who = (a: AssigneeInput) => everyone.find((w) => w.kind === a.kind && w.id === a.id);
  /** As the server has it: the lane follows the work. */
  function begin(c: Card) {
    if (!c.assignee || c.assignee.kind === "user" || c.work?.state === "working") return;
    Object.assign(c, { column: "in_progress", needsYou: undefined, work: { state: "working", startedAt: Date.now(), chat: { mateId: "nora" } } });
    setTimeout(() => { if (c.work?.state !== "working") return; Object.assign(c, { column: "done", rank: Math.min(0, ...ends("done", c.projectId)) - 1, work: { ...c.work, state: "done", endedAt: Date.now(), result: "All done." } }); said(c.projectId); }, 8000);
  }
  const api: ProjectsApi = {
    async create({ name, visibility = "team" }) { await change(); const made = project(`p${++n}`, name, { visibility, createdAt: Date.now() }); projects = [made, ...projects]; changed(); return made._id; },
    async rename(id, name) { await change(); projects = projects.map((p) => (p._id === id ? { ...p, name } : p)); changed(); },
    async archive(id) { await change(); projects = projects.filter((p) => p._id !== id); changed(); },
    people: async () => ({ ...copy(people), own: ["nora", "g1", "g2", "g3", "g4"] }),
    async board(id) { await wait(80); if (kind === "wrong") throw new Error("This could not be read yet. Check your connection."); return of(id); },
    async leave() {},
    onBoard(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    async addCard({ projectId, title, notes, column = "todo", assignee }) { await change(); const made = card(projectId, column, title, me, 0, { ...(notes ? { notes } : {}), ...(assignee ? { assignee: who(assignee) } : {}), createdAt: Date.now(), rank: Math.min(0, ...ends(column, projectId)) - 1 }); cards.push(made); said(projectId); return made._id; },
    async changeCard(id, { assignee, ...patch }) { await change(); const c = find(id), was = c.projectId; Object.assign(c, patch, assignee === undefined ? {} : { assignee: assignee ? who(assignee) : undefined, work: undefined }); said(was, c.projectId); },
    async moveCard(id, { column, beforeId, afterId }) {
      await change();
      const c = find(id), below = beforeId ? find(beforeId).rank : null, above = afterId ? find(afterId).rank : null, starts = column === "in_progress" && c.column !== column;
      Object.assign(c, { column, rank: above !== null && below !== null ? (above + below) / 2 : above !== null ? above + 1 : below !== null ? below - 1 : c.rank });
      if (starts) begin(c);
      said(c.projectId);
    },
    async startCard(id) { await change(); const c = find(id); begin(c); said(c.projectId); },
    async removeCard(id) { await change(); const c = find(id); cards = cards.filter((x) => x !== c); said(c.projectId); },
  };
  return {
    api,
    rows: (): Project[] | null => kind === "none" ? null : projects.map((p) => {
      const mine = cards.filter((c) => c.projectId === p._id);
      return { ...p, counts: Object.fromEntries(BOARD_COLUMNS.map((k) => [k, mine.filter((c) => c.column === k).length])) as Project["counts"], needsYou: mine.filter((c) => c.needsYou).length };
    }),
  };
}
