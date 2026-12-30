// Apps in the stand-in for the main process (dev-api.ts): one of every status, all of a bakery. Nothing is built.
//   ?apps=off  the organization has none    ?apps=none  no app yet    ?apps=member  not an admin: a new one is refused
//   ?kit  the tools for building here are not on this Mac yet, and the waitlist waits for them (=fail: the first download fails, =offline: every one does)
//   ?page  the waitlist has its first page
//   ?github=one|many|pick|on|copying|failed|stopped|empty|off  what its settings show of GitHub (one: a single account)    ?who=checking|refused
import type { AppAsk, AppKit, AppRow, AppsApi, AppSettings, AppSettingsApi, AppView, Item, Page, Rect, Runs } from "./types";

const params = new URLSearchParams(location.search), q = params.get("apps") ?? "all", hub = params.get("github") ?? "many";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, now = Date.now(), wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** A first page in a few shapes, as a cover shows one: a title, a button, and rows or cards. */
function picture(ground: string, ink: string, title: string, kind: "rows" | "cards" | "form") {
  const box = (x: number, y: number, w: number, h: number, o = 0.08, r = 14) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${ink}" opacity="${o}"/>`;
  const body = kind === "rows" ? [0, 1, 2, 3].map((i) => box(80, 270 + i * 82, 1040, 64) + box(104, 292 + i * 82, 200 + ((i * 67) % 140), 20, 0.45, 6) + box(1000, 288 + i * 82, 92, 28, 0.2)).join("")
    : kind === "cards" ? [0, 1, 2].map((i) => box(80 + i * 356, 270, 328, 280) + box(104 + i * 356, 294, 280, 150, 0.14) + box(104 + i * 356, 470, 170, 20, 0.45, 6) + box(104 + i * 356, 506, 110, 14, 0.25, 6)).join("")
      : [0, 1, 2].map((i) => box(80, 270 + i * 92, 160, 16, 0.4, 6) + box(80, 296 + i * 92, 620, 48)).join("") + box(80, 552, 190, 48, 0.85, 24);
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="${ground}"/><text x="80" y="170" font-family="-apple-system, sans-serif" font-size="58" font-weight="600" fill="${ink}">${title}</text>${box(80, 200, 380, 18, 0.25, 6)}${body}</svg>`)}`;
}

const covers: Record<string, string> = {
  orders: picture("#fff8ec", "#3b2a14", "Today's orders", "rows"), tasting: picture("#eef5ff", "#13315c", "Book a tasting", "form"),
  shifts: picture("#f0faf3", "#123d24", "Shifts this week", "cards"), suppliers: picture("#f7f3ff", "#2f1a5c", "Suppliers", "rows"), menu: picture("#fff1f0", "#5c1a13", "Spring menu", "cards"),
};
const row = (id: string, name: string, status: AppRow["status"], ago: number, more: Partial<AppRow> = {}): AppRow => ({ id: `app-${id}`, name, cover: covers[id] ? `${id}-1` : null, status, doing: null, since: null, url: null, unread: false, updatedAt: now - ago, mine: true, host: "dynamic", where: "cloud", ...more });

let rows: AppRow[] = q === "none" ? [] : [
  row("waitlist", "Weekend waitlist", params.has("kit") ? "waiting" : "building", 2 * MIN, { where: "mac", ...(params.has("kit") ? { doing: "Waiting for you" } : { doing: "Writing the app", since: now - 2 * MIN - 14_000 }) }),
  row("tasting", "Tasting bookings", "waiting", 12 * MIN, { doing: "Waiting for you", unread: true }),
  row("orders", "Wholesale orders", "live", 3 * HOUR, { url: "https://wholesale-orders.mates-apps.example", where: "mac" }),
  row("shifts", "Shift planner", "ready", 26 * HOUR),
  row("allergens", "Allergen checker for the counter and the wholesale catalogue", "failed", 2 * DAY),
  row("menu", "Spring menu", "paused", 9 * DAY, { host: "cloud" }),
  row("suppliers", "Suppliers", "live", 20 * DAY, { url: "https://suppliers.mates-apps.example", mine: false }),
];
if (q && Number(q) >= 0) { while (rows.length < Number(q)) rows.push(row(`more${rows.length}`, `App ${rows.length + 1}`, "live", rows.length * HOUR, { url: "https://app.mates-apps.example" })); rows = rows.slice(0, Number(q)); }

const ask: AppAsk = { id: "ask-1", questions: [
  { question: "Which look fits the bakery?", options: [{ label: "Warm", hint: "Cream and brown, like the shop", colors: ["#fff8ec", "#d98e3f", "#3b2a14"] }, { label: "Fresh", hint: "Green and white", colors: ["#f0faf3", "#3f9d62", "#123d24"] }, { label: "Plain", colors: ["#ffffff", "#8a8a8a", "#111111"] }] },
  { question: "How many people can one booking be for?", options: [{ label: "Up to 4" }, { label: "Up to 8" }, { label: "No limit", hint: "You confirm large ones yourself" }] },
] };
const LOCAL = "http://127.0.0.1:4310", HERE: Runs = { on: "claude", model: "opus" }, CLOUD: Runs = { on: "cloud", model: "casuro/auto" };
const preview = (id: string) => id.endsWith(":live") ? `https://${id.slice(4, -5)}.mates-apps.example` : rows.find((r) => r.id === id)?.where === "mac" ? LOCAL : `https://${id.slice(4)}--preview.mates-apps.example`;
const view = (id: string, more: Partial<AppView> = {}): AppView => ({ builder: { name: "Builder", face: "penguin" }, problem: null, ask: null, preview: "ready", previewUrl: preview(id), canPublish: true, version: null, publishing: null, publishError: null, newData: null, kit: null, ...(rows.find((r) => r.id === id)?.where === "mac" ? { runs: HERE, folder: `~/Library/Application Support/Mates/apps/${id}` } : { runs: { on: "cloud", model: "casuro/auto" }, folder: null }), ...more });
const views: Record<string, AppView> = {
  "app-waitlist": view("app-waitlist", params.has("page") ? {} : { preview: "building", previewUrl: null, canPublish: false, kit: params.has("kit") ? { is: "none" } : null }),
  "app-tasting": view("app-tasting", { ask }),
  "app-orders": view("app-orders", { version: 4, newData: "## Orders\n\n- customer\n- delivery day\n- **delivery window** (new)\n- lines: product, quantity\n\n## Customers\n\n- name, email, address" }),
  "app-shifts": view("app-shifts", { builder: { name: "Ivy", face: "koala" }, preview: "waking", publishError: "The app did not start: its first page answered with an error." }),
  "app-allergens": view("app-allergens", { preview: "building", previewUrl: null, canPublish: false, problem: "Its database could not be made." }),
  "app-menu": view("app-menu", { version: 2, canPublish: false }),
};

let n = 0;
const item = (kind: Item["kind"], text: string, ago = 0): Item => ({ id: `ai${++n}`, at: ago ? now - ago : Date.now(), kind, text });
const chats: Record<string, Item[]> = {
  "app-waitlist": [item("user", "A waitlist for Saturday mornings: people leave a name and a number, and we text them when their table is free.", 3 * MIN), ...(params.has("kit") ? [] : [item("mate", "I'm building a page for guests to join and a list for the counter, with a button that marks a table free.", 2 * MIN)])],
  "app-tasting": [item("user", "Let people book a cake tasting. Tuesdays and Thursdays, two slots a day.", 40 * MIN), item("mate", "The booking page works: a guest picks a day and a slot, and gets a confirmation. I went with the warm look and up to 4 people.", 12 * MIN)],
  "app-orders": [item("user", "Our cafes order bread by email and we lose track. Make one place for it.", 6 * DAY), item("mate", "**Wholesale orders** is ready. Each cafe signs in and orders for a day; you see the day's total by product.", 6 * DAY - 9 * MIN), item("user", "Add a delivery window to each order.", 3 * HOUR + 8 * MIN), item("mate", "Each order now has a delivery window: early, morning or midday. It is in the preview; publish it when you are happy.", 3 * HOUR)],
  "app-shifts": [item("user", "Who works when, for six people.", 27 * HOUR), item("mate", "The week is a grid: tap a square to add someone. It warns when a person is on twice.", 26 * HOUR)],
  "app-allergens": [item("user", "A page where staff type a product and see its allergens.", 2 * DAY), item("error", "Its database could not be made.", 2 * DAY - MIN)],
  "app-menu": [item("user", "One page with the spring menu.", 12 * DAY), item("mate", "The menu is up, with a photo for each item.", 12 * DAY - 6 * MIN)],
};

/** `changed`: the rows are not what they were. `cover` draws a stand-in for a view over the window, or takes it away. */
export function createApps(on: { changed(): void; item(id: string, item: Item): void; cover(rect: Rect | null, title: string, body: string): void }) {
  const told = new Set<(id: string, app: AppView) => void>(), pages = new Set<(id: string, page: Page) => void>();
  const of = (id: string) => { const r = rows.find((x) => x.id === id); if (!r) throw new Error("There is no such app."); if (!r.mine) throw new Error("Only its maker or an admin can work on this app."); return r; };
  const patch = (id: string, more: Partial<AppRow>) => { rows = rows.map((r) => (r.id === id ? { ...r, ...more } : r)); on.changed(); };
  const show = (id: string, more: Partial<AppView>) => { if (!views[id]) return; views[id] = { ...views[id], ...more }; told.forEach((cb) => cb(id, copy(views[id]))); };
  const say = (id: string, kind: Item["kind"], text: string, to?: Item) => { const i: Item = { ...item(kind, text), ...(to && (to.kind === "user" || to.kind === "mate") ? { reply: { id: to.id, kind: to.kind, text: to.text.slice(0, 2000) } } : {}) }; (chats[id] ??= []).push(i); on.item(id, i); };
  const turns: Record<string, number> = {};
  const rest = (id: string): AppRow["status"] => (views[id]?.version ? "live" : "ready");
  /** A turn of the builder, in a few seconds. */
  async function work(id: string, end: string) {
    const turn = (turns[id] = (turns[id] ?? 0) + 1);
    for (const doing of ["Thinking", "Writing the app", "Checking the app", "Saving a version"]) {
      patch(id, { status: "building", doing, since: rows.find((r) => r.id === id)?.since ?? Date.now() });
      await wait(1500);
      if (turns[id] !== turn) return;
    }
    say(id, "mate", end);
    patch(id, { status: rest(id), doing: null, since: null, updatedAt: Date.now(), unread: true });
    show(id, { preview: "ready", previewUrl: preview(id), canPublish: true });
  }
  /** The tools, in a few seconds: every app that waits is told, and goes on by itself after. */
  let tools = !params.has("kit"), fetching = false, failed = false;
  async function fetchKit() {
    if (fetching || tools) return;
    fetching = true;
    const waits = () => rows.filter((r) => views[r.id]?.kit).map((r) => r.id), total = 412_000_000, tell = (kit: AppKit | null, more: Partial<AppRow>) => { for (const id of waits()) { patch(id, more); show(id, { kit }); } };
    for (let part = 0; part <= 100; part += 2) {
      tell({ is: "downloading", done: (total * part) / 100, total }, { status: "building", doing: "Downloading its tools", since: null });
      await wait(120);
      if (part === 40 && (params.get("kit") === "offline" || (params.get("kit") === "fail" && !failed))) { failed = true; fetching = false; tell({ is: "failed", why: "You are offline." }, { status: "waiting", doing: "Waiting for you" }); return; }
    }
    tools = true; fetching = false;
    const ids = waits();
    tell(null, { status: "building", doing: "Thinking", since: Date.now() });
    for (const id of ids) void work(id, FIRST);
  }
  const FIRST = "The first version works. Have a look in the preview.";
  const page = (id: string, url: string) => pages.forEach((cb) => cb(id, { url, title: rows.find((r) => r.id === id)?.name ?? "", loading: false, canBack: false, canForward: false }));

  const api: AppsApi = {
    async create({ prompt, host, runs }) {
      await wait(600);
      if (q === "member") throw new Error("Only an admin of this account can create an app.");
      const id = `app-new${++n}`, where = runs.on === "cloud" && host !== "mac" ? "cloud" as const : "mac" as const, waits = where === "mac" && !tools, name = prompt.trim().split(/\s+/).slice(0, 5).join(" ") || "New app";
      rows = [{ ...row("x", name, "building", 0), id, host, where, ...(waits ? { status: "waiting" as const, doing: "Waiting for you" } : { doing: "Thinking", since: Date.now() }) }, ...rows];
      views[id] = view(id, { preview: "building", previewUrl: null, canPublish: false, runs, kit: waits ? { is: "none" } : null });
      say(id, "user", prompt);
      if (waits) on.changed(); else void work(id, FIRST);
      return id;
    },
    cover: async (id) => covers[id.slice(4)] ?? null,
    async get(id) { of(id); await wait(150); if (views[id].preview === "waking") setTimeout(() => show(id, { preview: "ready" }), 4000); return copy(views[id]); },
    onApp: (cb) => { told.add(cb); return () => { told.delete(cb); }; },
    chat: async (id) => { of(id); return copy(chats[id] ?? []); },
    older: async () => false,
    async send(id, text, more) { of(id); say(id, "user", text, chats[id]?.find((i) => i.id === more?.replyTo)); show(id, { ask: null }); void work(id, "Done. The change is in the preview."); },
    async stop(id) { turns[id] = (turns[id] ?? 0) + 1; say(id, "note", "Stopped."); patch(id, { status: rest(id), doing: null, since: null }); },
    async seen(id) { if (rows.find((r) => r.id === id)?.unread) patch(id, { unread: false }); },
    async answer(id, askId, picks) {
      const a = views[id]?.ask;
      if (a?.id !== askId) return;
      show(id, { ask: null });
      const words = a.questions.map((x, i) => (picks?.[i] ? `${x.question} ${picks[i]}` : "")).filter(Boolean).join("\n");
      if (words) await api.send(id, words); else patch(id, { status: rest(id), doing: null });
    },
    async publish(id, agreed) {
      of(id);
      if (views[id].newData && !agreed) throw new Error("This update changes what the app keeps. Agree to it first.");
      const version = (views[id].version ?? 0) + 1;
      for (const step of ["building", "migrating", "starting"] as const) { show(id, { publishing: { version, step }, canPublish: false, publishError: null, newData: null }); patch(id, { status: "building", doing: "Publishing" }); await wait(1600); }
      show(id, { publishing: null, version });
      patch(id, { status: "live", doing: null, url: `https://${id.slice(4)}.mates-apps.example`, updatedAt: Date.now() });
    },
    async retry(id) { await wait(500); show(id, { problem: null }); void work(id, "It is set up now, and the first version works."); },
    async rename(id, name) { of(id); await wait(200); patch(id, { name: name.trim() }); },
    async pause(id) { of(id); await wait(300); patch(id, { status: "paused", url: null }); },
    async resume(id) { of(id); await wait(300); patch(id, { status: "live", url: `https://${id.slice(4)}.mates-apps.example` }); },
    async remove(id) { of(id); await wait(400); rows = rows.filter((r) => r.id !== id); on.changed(); },
    async setHost(id, host) {
      const was = of(id).where, where = host === "dynamic" ? was : host, { runs } = views[id];
      patch(id, { host, going: where === was ? undefined : where });
      if (where === "mac" && was === "cloud" && !tools) { patch(id, { status: "waiting", doing: "Waiting for you" }); show(id, { kit: { is: "none" } }); return; }
      await wait(where === was ? 300 : 1500);
      patch(id, { where, going: undefined });
      const { folder, previewUrl } = view(id);
      show(id, { runs: where === "cloud" && runs?.on !== "cloud" ? CLOUD : runs, folder, previewUrl: views[id].previewUrl && previewUrl });
    },
    async setRuns(id, runs) { of(id); if (runs.on !== "cloud") patch(id, { where: "mac" }); show(id, { ...view(id), ...views[id], runs, folder: view(id).folder }); },
    async getKit() { void fetchKit(); },
    openFolder: async () => {},
    openWeb: async (id) => { window.open(`https://app.getmates.co/apps/${id}`, "_blank", "noopener"); },
    preview: {
      show: async (id, rect) => { on.cover(rect, rows.find((r) => r.id === id.replace(":live", ""))?.name ?? "", preview(id)); if (rect) page(id, `${preview(id)}/`); },
      still: async (id) => covers[id.slice(4).replace(":live", "")] ?? null,
      async stop(id) { await wait(300); show(id, { preview: "stopped" }); },
      async start(id) { show(id, { preview: "waking" }); await wait(1500); show(id, { preview: "ready" }); },
      usage: async (id) => (views[id].preview === "ready" ? { memory: 312_000_000 + Math.random() * 4_000_000, cpu: 2 + Math.random() * 4 } : null),
      async reload(id) { if (id.endsWith(":live")) return; show(id, { preview: "waking" }); await wait(1200); show(id, { preview: "ready" }); },
      go: async (id, where) => { if (where.startsWith("/")) page(id, preview(id) + where); },
      onPage: (cb) => { pages.add(cb); return () => { pages.delete(cb); }; },
    },
  };

  // ---- its settings window ----
  const heard = new Set<(id: string, value: AppSettings | { error: string }) => void>(), kept: Record<string, AppSettings> = {}, sha = (i: number) => (((i + 1) * 0x9e3779b1) >>> 0).toString(16).padStart(8, "0").repeat(5);
  const SAVED: [string, number, number | null][] = [["Delivery window on each order", 3 * HOUR, null], ["Total by product at the top", DAY, 4], ["Smaller type on phones", DAY + HOUR, null], ["Cafes can repeat last week's order", 4 * DAY, 3], ["Sign-in for each cafe", 6 * DAY - 9 * MIN, 2], ["First version", 6 * DAY, 1]];
  const versions = SAVED.map(([title, ago, number], i) => ({ commit: sha(i), title, at: now - ago, number, live: number === 4, canRestore: i > 0 }));
  const changes = versions.slice(0, 5).map(({ commit, title, at }, i) => ({ commit: commit.slice(0, 7), title, at, url: hub === "copying" && !i ? null : `https://github.com/corner-bakery/wholesale-orders/commit/${commit}` }));
  const repo = (owner: string, name: string, state: "copying" | "copied" | "failed" | "stopped" | "empty") => ({ name: `${owner}/${name.toLowerCase().replaceAll(" ", "-")}`, url: "https://github.com/corner-bakery/wholesale-orders", state, commit: state === "copying" || state === "empty" ? null : changes[0].commit, at: now - 3 * MIN, text: { copying: "Copying…", copied: null, failed: "GitHub did not take the last change.", stopped: "Someone changed the code on GitHub. Mates has stopped copying to it.", empty: "Nothing copied yet." }[state] });
  function settingsOf(id: string): AppSettings {
    const { name, url, status } = of(id), who = params.get("who"), is = hub === "on" ? "copied" : hub, live = !!views[id].version;
    kept[id] ??= {
      name, address: null, running: "draft", moreVersions: false, versions: live ? versions : views[id].preview === "building" ? [] : [{ ...versions[5], number: null, canRestore: false }],
      who: { is: who === "checking" ? "public" : "private", canBePublic: live, note: who === "checking" ? "Checking the app before it opens to everyone." : who === "refused" ? "It stays private." : null, reasons: who === "refused" ? ["Its first page asks for a card number."] : [] },
      github: hub === "off" ? null : { step: hub === "pick" ? "pick" : "idle", accounts: hub === "pick" ? ACCOUNTS : [], repo: is === "copied" || is === "copying" || is === "failed" || is === "stopped" || is === "empty" ? repo("corner-bakery", name, is) : null, changes },
      secrets: live ? [{ name: "STRIPE_SECRET_KEY", purpose: "Takes payments", host: "api.stripe.com", needed: true, preview: true, live: false }, { name: "RESEND_API_KEY", purpose: "Sends the order confirmations", host: "api.resend.com", needed: true, preview: true, live: true }, { name: "ORDERS_SHEET_ID", purpose: null, host: null, needed: false, preview: true, live: true }] : [],
      people: live ? [{ id: "p1", email: "orders@harbour-cafe.example", role: "member", joined: true }, { id: "p2", email: "sam@cornerbakery.example", role: "admin", joined: true }, { id: "p3", email: "kitchen@northside.example", role: "member", joined: false }] : [],
    };
    return { ...kept[id], name, address: (url ?? (live ? `https://${id.slice(4)}.mates-apps.example` : null))?.replace("https://", "") ?? null, running: status === "paused" ? "paused" : live ? "live" : "draft" };
  }
  const ACCOUNTS = [{ id: 1, login: "naomi-bakes", organization: false, picture: null }, { id: 2, login: "corner-bakery", organization: true, picture: null }];
  const keep = (id: string, more: Partial<AppSettings>) => { settingsOf(id); Object.assign(kept[id], more); heard.forEach((cb) => cb(id, copy(settingsOf(id)))); };
  const github = (id: string, more: Partial<NonNullable<AppSettings["github"]>>) => keep(id, { github: { ...settingsOf(id).github!, ...more } });
  const pickGithub = async (id: string, account: number) => { github(id, { step: "connecting", accounts: [] }); await wait(900); github(id, { step: "idle", repo: repo(ACCOUNTS.find((a) => a.id === account)!.login, of(id).name, "copying") }); await wait(1500); github(id, { repo: repo(ACCOUNTS.find((a) => a.id === account)!.login, of(id).name, "copied") }); };
  let signing = 0;
  const settings: AppSettingsApi = {
    async open(id) { await wait(200); return copy(settingsOf(id)); },
    close: async () => { signing++; },
    onChange: (cb) => { heard.add(cb); return () => { heard.delete(cb); }; },
    olderVersions: async () => false,
    async restore(id, commit) { await wait(500); const all = settingsOf(id).versions, v = all.find((x) => x.commit === commit)!; keep(id, { versions: [{ ...v, commit: sha(100 + ++n), title: `Restored: ${v.title}`, at: Date.now(), number: null, live: false, canRestore: false }, ...all.map((x) => ({ ...x, canRestore: true }))] }); show(id, { canPublish: true }); },
    async connectGithub(id) { const mine = ++signing; github(id, { step: "signing-in" }); await wait(2500); if (mine !== signing) return; if (hub === "one") await pickGithub(id, 2); else github(id, { step: "pick", accounts: ACCOUNTS }); },
    pickGithub,
    async cancelGithub(id) { signing++; github(id, { step: "idle", accounts: [] }); },
    async retryGithub(id) { const { name } = of(id); github(id, { repo: repo("corner-bakery", name, "copying") }); await wait(1500); github(id, { repo: repo("corner-bakery", name, "copied") }); },
    async disconnectGithub(id) { await wait(300); github(id, { repo: null }); },
    async saveSecret(id, { name, preview, live }) { await wait(300); if (name.startsWith("CASURO_")) throw new Error(`${name} is set by Mates`); const all = settingsOf(id).secrets, was = all.find((s) => s.name === name) ?? { name, purpose: null, host: null, needed: false, preview: false, live: false }, next = { ...was, preview: was.preview || !!preview, live: was.live || !!live }; keep(id, { secrets: all.includes(was) ? all.map((s) => (s === was ? next : s)) : [...all, next] }); return { name }; },
    async removeSecret(id, { name, space }) { await wait(300); keep(id, { secrets: settingsOf(id).secrets.map((s) => (s.name === name ? { ...s, [space]: false } : s)).filter((s) => s.needed || s.preview || s.live) }); },
    async setWho(id, is) { await wait(300); keep(id, { who: { ...settingsOf(id).who, is, note: is === "public" ? "Checking the app before it opens to everyone." : null, reasons: [] } }); },
    async addPerson(id, { email, role }) { await wait(300); const all = settingsOf(id).people; keep(id, { people: all.some((p) => p.email === email) ? all.map((p) => (p.email === email ? { ...p, role } : p)) : [...all, { id: `p${++n}`, email, role, joined: false }] }); },
    async setPersonRole(id, person, role) { await wait(300); keep(id, { people: settingsOf(id).people.map((p) => (p.id === person ? { ...p, role } : p)) }); },
    async removePerson(id, person) { await wait(300); keep(id, { people: settingsOf(id).people.filter((p) => p.id !== person) }); },
  };
  return { settings, rows: (): AppRow[] | null => (q === "off" ? null : copy(rows)), api };
}
