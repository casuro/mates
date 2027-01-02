// A stand-in for the main process, used only in `vite` in a plain browser (main.tsx): a small bakery's
// mates, in every state the screens can show. The address picks the case:
//   ?pair (June lives on both sides; =away: her Mac stands in for Casuro, =held: Casuro went away in the middle of something, =sending: a message has not reached it, =macs: some was said on another Mac)   ?models=none   ?plans=both|claude|codex|none|signedout|key|checking   ?mates=none (none on this Mac; =12: that many)   ?projects=6   ?apps=20 (that many)   ?bare (no pictures)   ?cloud=out|ended|offline|late|broke (nobody known on this Mac, signed out with what was last seen, out of reach, its mates come after 3 seconds, out of credits)   ?broken (a mate that could not be opened)   ?slow (the sign-in waits a minute)   ?quiet (nobody needs anything)   ?mates=16   ?activity=none   ?update=available|downloading|ready|failed (a newer version; its button goes on from there)
//   ?own (a server of the person's own, with hundreds of models)
//   ?first (somebody opens the app for the first time, with nothing in it and Claude found; =known: they have mates in the cloud. ?plans and ?cloud as above)
//   ?jobs (Nora and Mila gave tasks to outside agents, in every state; =old: a server without "always allow")
//   ?avatar, ?makers, ?making: avatars of their own (dev-avatars.ts)
//   ?speech (messages can be read out loud, as silence; =slow: nothing ever comes, =fetch: the voices are fetched first, =offline: they cannot be)
//   devVoice: what the voice of a call does (dev-voice.ts)
//   ?share               the first mate has made its copy to share ready
//   ?lessons=none|broke  what Wingmate can teach   ?lesson (one that somebody shared is opened by its link; =gone: it is not shared any more)
//   ?logins=none|broke   ?login (asks whether to keep a login on the first page shown; =long: a long one, =two: another in its place after 3 s, and one more 1 s after the first answer)
//   ?delete=plan|broke  deleting the account is refused, or fails
//   ?report (Report a Problem is open; =save: there is no place for issues, =fail: it is too long, =empty: no log)   ?crash (the error screen)
//   ?app=building|waiting|ready|live|failed|deleted  June had an app made
// Mates of both homes are there at once.
import type { Lesson, Account, ActivityRow, Agent, AgentStatus, Api, Can, Home, Host, Item, Known, Login, Mate, Need, OutsideJob, Page, Rect, Routine, Schedule, PlanUsage, Spoken, State, Template, TextSize, Wingmate } from "./types";

import { createApps } from "./dev-apps";
import { createAvatars } from "./dev-avatars";
import { phone } from "./dev-phone";
import { outsideKinds } from "./dev-agents";
import { createProjects } from "./dev-projects";
import { openCall } from "./dev-voice";
import { isAdmin, settingsApi } from "./dev-settings";
import { FIRST_RUN } from "./first/first-run";
import { remember } from "./lib";

const q = new URLSearchParams(location.search);
const fresh = q.has("first"), stranger = fresh && q.get("first") !== "known", plans = q.get("plans") ?? (fresh ? "claude" : "both");
const MIN = 60_000, HOUR = 60 * MIN, now = Date.now();
let n = 0;
const id = () => `x${++n}`;
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

const ok: AgentStatus = { installed: true, ok: true };
const claudeOut: AgentStatus = { installed: true, ok: false, reason: "Claude Code is not signed in." };
const noCodex: AgentStatus = { installed: false, ok: false, reason: "Codex is not installed." };
const PLANS: Record<string, Record<Agent, AgentStatus> | null> = {
  both: { claude: ok, codex: ok }, claude: { claude: ok, codex: noCodex }, codex: { claude: claudeOut, codex: ok },
  none: { claude: { installed: false, ok: false, reason: "Claude Code is not installed." }, codex: noCodex },
  signedout: { claude: claudeOut, codex: noCodex },
  key: { claude: { installed: true, ok: false, reason: "Claude Code is signed in with a key, not a Claude plan." }, codex: { installed: true, ok: false, reason: "Codex is not signed in." } },
  checking: null,
};
const TEMPLATES: Template[] = [
  { id: "follow-up", name: "Follow-up", face: "red-panda", job: "Make sure nothing we are waiting for is forgotten: quotes we sent, emails nobody answered and invoices that are not paid.\n\nKeep a list in your files of what is open: who it is with, what it is about, the amount if there is one, when we last wrote and when to write again. Look in our email and our invoicing tool to keep it right.\n\nWhen something is late, write a friendly, short reminder in our tone and show it to me before it goes. Wait about three working days for a quote or a reply, and until the day after the due date for an invoice, unless I say otherwise. Get a little firmer each time and never rude. After the third reminder stop, and ask me what to do.", starters: ["Who still owes us a reply?", "Check for unpaid invoices and draft the reminders", "Every weekday at 9, tell me what needs chasing"] },
  { id: "scheduler", name: "Scheduler", face: "penguin", job: "Look after my calendar and find times for meetings.\n\nWhen someone wants to meet, check my calendar, suggest two or three times that suit, and write the reply for me to look at. Always give times in the other person's time zone as well as mine. Leave some time between meetings and keep lunch free. Before a meeting is booked, moved or cancelled, show me who, when and where.\n\nRemember in your notes how I like my days: when I start and finish, which days are for quiet work, and how long meetings usually take.", starters: ["What does my week look like?", "Find 30 minutes with someone next week", "Every weekday at 8, send me my day"] },
  { id: "office-admin", name: "Office admin", face: "elephant", job: "Take care of the small office jobs that eat up the day: filling in forms, looking things up, comparing suppliers, keeping lists and records tidy, and ordering what we run out of.\n\nKeep lists as simple files I can open. When you compare things, give me a short table with prices, and say which one you would choose and why. Fill in as much of a form or an order as you can and leave the last step for my yes. Note where things are kept and which suppliers we use, so I only have to tell you once.", starters: ["Compare three suppliers for office coffee", "Make a list of our subscriptions and when they renew", "Fill in a form for me"] },
  { id: "team-update", name: "Team update", face: "koala", job: "Write the regular update that tells our team where things stand.\n\nGather it from the places we work in, such as our task board, shared documents and team chat, and ask me for what you cannot see. Keep it to one screen: what got done, what is next, what is stuck and who can help. Name people for good work. Leave out anything private about a person, and anything you could not check.\n\nShow me the draft first. After my yes, post it where we usually do. Keep a copy of each update in your files, so the next one can say what changed.", starters: ["Draft this week's team update", "What got finished since the last update?", "Every Friday at 15:00, prepare the update"] },
  { id: "executive-assistant", name: "Executive assistant", face: "penguin", job: "Look after my inbox and my calendar, so I can keep my mind on the work.\n\nEvery morning, tell me in a few lines what today looks like and which emails need me. Sort the rest, and draft the replies in my tone. Find times for meetings, leave some time between them, and have what I need ready before each one: who it is with, what it is about and what we said last time.\n\nShow me every email and every booking before it goes out. Note how I like my days and who matters most, so I only have to tell you once.", starters: ["What needs me today?", "Draft replies to the emails I have not answered", "Every weekday at 8, send me my day"] },
  { id: "chief-of-staff", name: "Chief of staff", face: "elephant", job: "Help me run the company: keep what matters most in front of me, and see to it that things get done.\n\nKeep a list in your files of our priorities, the decisions waiting for me, and who promised what by when. After a meeting, write down what was decided and who does it, and ask about what is late. When I need a plan or a decision, start with what you would do, then say why, on one page.\n\nTell me when something is stuck, or when I spend my time on the wrong thing. Show me anything for the team before it goes out.", starters: ["Which decisions are waiting for me?", "Turn my priorities into a plan for this month", "Every Friday at 15:00, tell me what is late and who has it"] },
  { id: "personal-assistant", name: "Personal assistant", face: "red-panda", job: "Take care of the everyday things around my work: trips, bookings, orders, reminders and forms.\n\nWhen I need something, find two or three good choices, say which one you would take and why, and get it ready up to the last step. Before anything is paid, booked or sent, show me what it is and what it costs. Remind me in good time of birthdays, renewals and what I said I would do.\n\nRemember what I like, such as seats, food, shops and sizes, so I only have to tell you once.", starters: ["Plan a trip for me", "Find a table for two on Friday evening", "Remind me of what I said I would do"] },
];

const efforts = (names: string) => names.split(" ").map((x) => ({ id: x, name: x === "xhigh" ? "Extra high" : x[0].toUpperCase() + x.slice(1) }));
const ALL = efforts("low medium high xhigh max");
const CLAUDE_FAST = { note: "Fast is paid from usage credits, on top of your plan." }, CODEX_FAST = { note: "2x speed, increased usage" };
/** ?models=none: not read yet, or a tool too old to say. */
const agentModels: State["agentModels"] = q.get("models") === "none" ? { claude: { models: [] }, codex: { models: [] } } : {
  claude: { version: "2.1.346", update: "claude update", models: [
    { id: "opus", name: "Opus 5.5", default: true, efforts: ALL, fast: CLAUDE_FAST },
    { id: "fable", name: "Fable 5.2", efforts: ALL, fast: CLAUDE_FAST },
    { id: "sonnet", name: "Sonnet 5.5", efforts: ALL },
    { id: "haiku", name: "Haiku 5.5", efforts: ALL },
    { id: "claude-fable-5-1", name: "Fable 5.1", older: true, efforts: ALL },
    { id: "claude-opus-4-6", name: "Opus 4.6", older: true, efforts: efforts("low medium high max") },
    { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", older: true, efforts: [] },
    { id: "sample-next", name: "Sample next", efforts: ALL, needs: "2.1.350" },
  ] },
  codex: { version: "0.177.4", update: "codex update", models: [
    { id: "gpt-6.3-astra", name: "GPT-6.3-Astra", default: true, efforts: ALL, effort: "low", fast: CODEX_FAST },
    { id: "gpt-6.2-astra", name: "GPT-6.2-Astra", efforts: ALL, effort: "low", fast: CODEX_FAST },
    { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", efforts: ALL, effort: "low", fast: CODEX_FAST },
    { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", efforts: ALL, effort: "low", fast: { note: "1.5x speed" } },
  ] },
};

const MAC: Can = { agents: true, models: false, browser: true, computer: false, phone: false, notes: true, files: true, writeRoutines: true, clearChat: true, known: true, approvals: ["ask", "edits", "auto", "full"] };
const CLOUD: Can = { agents: false, models: true, browser: false, computer: true, phone: true, notes: false, files: false, writeRoutines: false, clearChat: false, known: false, approvals: new URLSearchParams(location.search).get("access") === "none" ? [] : MAC.approvals }; // ?access=none: a server without the setting
const mate = (id: string, name: string, face: string, more: Partial<Mate> = {}): Mate => ({ id, home: "mac", host: "dynamic", sides: [more.home ?? "mac"], removes: [], can: MAC, name, face, job: TEMPLATES[0].job, template: "follow-up", since: null, agent: "claude", createdAt: now - 40 * HOUR, status: "idle", doing: null, unread: false, ...(more.home === "cloud" ? {} : { approval: "ask" }), ...more });
const mates: Mate[] = fresh || q.get("mates") === "none" ? [] : [
  mate("mila", "Mila", "red-panda:yellow", { since: now - 12 * MIN, status: "waiting", doing: "Waiting for you", model: "opus", effort: "high", context: { used: 61_400, of: 200_000 } }),
  mate("otto", "Otto", "elephant:cyan", { since: now - 3 * MIN, template: "office-admin", status: "working", doing: "Reading northmill.example", model: "fable", effort: "medium", fast: true, approval: "auto", context: { used: 171_000, of: 200_000 } }),
  mate("pip", "Pip", "penguin:blue", { unread: true, agent: "codex", model: "gpt-6.2-sol", effort: "medium", approval: "full", context: { used: 9_300, of: 272_000 } }),
  mate("kaya", "Kaya", "koala:purple", { approval: "edits", status: "waiting", doing: "Waiting for you" }),
  mate("june", "June", "penguin:orange", { template: "scheduler", job: TEMPLATES[1].job }),
];
for (let i = mates.length; i < Number(q.get("mates")); i++) mates.push(mate(`more${i}`, ["Ada", "Bo", "Cleo", "Dov", "Esme", "Finn", "Greta", "Hugo", "Iris", "Jonas", "Lotte"][i - 5] ?? `Mate ${i}`, ["koala:green", "penguin:cyan", "red-panda:purple", "elephant:yellow"][i % 4]));
const letter = `Hi Dana,\n\nThank you again for having us at the spring market. We loved it.\n\nI am writing about invoice 1042 for $1,280, which was due on Friday 11 December. It may have slipped past in the rush before the holidays, so I have attached it once more.\n\nIf it is already on its way, please ignore this. If anything on it looks wrong, tell me and I will put it right today.\n\nFor January we are planning two new boxes, and I would like to keep your Thursday slot for you:\n\n1. The breakfast box, with rolls, two kinds of croissant and jam.\n2. The meeting box, with small cakes and fruit, for up to twelve people.\n\nBoth can be delivered before 8:30. Tell me which you would like to try and I will bring a sample.\n\nWarm wishes,\nLena\nCorner Bakery`;
let needs: Need[] = q.has("quiet") || !mates.length ? [] : [
  { id: "n1", mateId: "mila", at: now - 6 * MIN, kind: "approve", title: "Press \u201cSend\u201d", site: "mail.google.com", why: "The invoice is 13 days late and this is the first reminder.", fields: [{ label: "To", value: "dana@riversidecafe.example" }, { label: "Subject", value: "Invoice 1042, a friendly reminder" }, { label: "Message", value: letter }] },
  { id: "n2", mateId: "kaya", at: now - 25 * MIN, kind: "question", title: "Which week should the update cover?", choices: ["This week", "Last week", "Both, since nothing went out last Friday"] },
  { id: "n3", mateId: "kaya", at: now - 24 * MIN, kind: "takeover", title: "Sign in to Trello", site: "trello.com" },
  { id: "n5", mateId: "kaya", at: now - 20 * MIN, kind: "approve", title: "Press \u201cContinue\u201d", site: "trello.com", always: "Always press \u201cContinue\u201d on trello.com", why: "It opens the board with last week's cards." },
  { id: "n4", mateId: "mila", at: now - 3 * MIN, kind: "question", title: "What should I offer if they ask to pay in two parts?" },
];
if (q.has("broken")) mates.push(mate("lost", "Could not be opened", "penguin", { template: null, job: "", problem: "This mate could not be opened. What it has is still there: ~/Library/Application Support/Mates/mates/lost" }));
if (q.has("quiet")) for (const m of mates) { m.status = "idle"; m.doing = null; m.since = null; }

const item = (kind: Item["kind"], text: string, ago: number, more: Partial<Item> = {}): Item => ({ id: id(), at: now - ago * MIN, kind, text, ...more });
const sharedMates = new Map<string, string>(), isOut = () => !cloud.account;
const copyOf = (m: Mate) => `---\ntype: mate\nname: ${m.name}\nface: ${m.face}\n---\n\n${m.job}\n\n## What it knows\n- Invoices go out on the first of the month\n\n## Routines\n- Weekly plan: every Monday at 08:00\n  Look at the week and say what matters most.\n`;
const chats: Record<string, Item[]> = {
  mila: [
    item("user", "Who still owes us money?", 1500), item("step", "Opened the invoice list", 1499), item("step", "Read 14 invoices", 1498), item("step", "Searched the inbox for \u201cinvoice\u201d", 1497),
    item("mate", "Three invoices are late:\n\n| Customer | Invoice | Amount | Due |\n|---|---|---|---|\n| Riverside Cafe | 1042 | $1,280 | 11 Dec |\n| Hartley & Sons | 1039 | $415 | 4 Dec |\n| The Tin Shed | 1031 | $96 | 27 Nov |\n\nHartley wrote on Monday that theirs **goes out this week**, so I would wait. Shall I remind the other two?", 1496, { id: "mila-late" }),
    item("user", "Yes please, Riverside first. Keep it warm, Dana is a good customer.", 12, { reply: { id: "mila-late", kind: "mate", text: "Three invoices are late:\n\n| Customer | Invoice | Amount | Due |\n|---|---|---|---|\n| Riverside Cafe | 1042 | $1,280 | 11 Dec |\n\nHartley wrote on Monday that theirs **goes out this week**, so I would wait. Shall I remind the other two?" } }), item("step", "Opened mail.google.com", 11), item("step", "Read the last emails with Dana", 10), item("step", "Attached invoice-1042.pdf", 8), item("step", "Wrote a reply", 7),
    item("mate", "The reminder for Dana is ready. I kept it short and added the January boxes she [asked about](https://example.com/boxes).", 6),
    ...(q.has("share") ? [item("user", "Make a copy of you that I can share, with our office hours in it.", 3), item("step", "Prepared a copy to share", 2, { share: true }), item("mate", "It is ready, with the office hours on Tuesdays. Nobody's name is in it.", 1)] : []),
  ],
  otto: [
    item("user", "Find us a cheaper flour supplier. We use about 200 kg a month.", 3), item("step", "Searched for \u201corganic flour wholesale 25 kg\u201d", 2.6), item("step", "Read shipton-mill.example", 2.2), item("step", "Read bakersbulk.example/prices", 1.6), item("step", "Read northmill.example", 0.8),
    item("user", "Delivery has to be before 6 in the morning", 0.6, { queued: true }), item("user", "And no palm oil in anything", 0.4, { queued: true }),
  ],
  pip: [
    item("user", "", 200, { routine: "Morning plan" }), item("step", "Opened calendar.google.com", 199),
    item("mate", "### Thursday\n\n- **9:30** Tasting with the Hartley team, at the shop\n- **13:00** Lunch, kept free\n- **15:00** Call with the bank, their number is in the invite\n\nThe oven service at 16:00 clashes with the school pickup. I can ask them for Friday morning.\n\n> We come Fridays between 8 and 11.\n\nUse `Order 7781` when they call.", 198),
    item("user", "Ask them for Friday", 150), item("note", "Stopped.", 149), item("user", "Sorry, go ahead", 148), item("error", "Codex could not finish: you have reached your plan's limit until 14:00.", 147),
  ],
  kaya: [item("user", "Write the team update", 26), item("step", "Opened trello.com", 25)],
};
const known: Record<string, Known[]> = { mila: [{ site: "calendar.google.com" }, { site: "mail.google.com", button: "Archive" }] };
const notes: Record<string, string> = { mila: "Tone: warm, short, first names.\n\nWait three working days before a first reminder.\nHartley & Sons always pay late, but they pay.\nNever write to The Tin Shed on Mondays, they are closed.\n" };
const say = (s: Schedule) => "minutes" in s ? (s.minutes % 60 ? `Every ${s.minutes} minutes` : s.minutes === 60 ? "Every hour" : `Every ${s.minutes / 60} hours`) : `${s.every === "day" ? "Every day" : s.every === "weekday" ? "Weekdays" : `Every ${s.every[0].toUpperCase()}${s.every.slice(1)}`} at ${new Date(`2026-01-01T${s.at}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
/** The next time a schedule comes round, near enough for looking at. */
function next(s: Schedule): number {
  if ("minutes" in s) return Date.now() + s.minutes * 60_000;
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"], d = new Date();
  const [h, m] = s.at.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  const fits = () => d.getTime() > Date.now() && (s.every === "day" || (s.every === "weekday" ? d.getDay() % 6 !== 0 : days[d.getDay()] === s.every));
  while (!fits()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
const routine = (name: string, task: string, schedule: Schedule, more: Partial<Routine> = {}): Routine => ({ id: id(), name, task, schedule, said: say(schedule), paused: false, nextAt: next(schedule), ...more });
const routines: Record<string, Routine[]> = {
  mila: [
    routine("Unpaid invoices", "Check for invoices past their due date and draft a reminder for each.", { every: "weekday", at: "09:00" }),
    routine("Quotes nobody answered", "Find quotes with no reply for three working days.", { every: "monday", at: "10:30" }),
    routine("Watch the inbox", "Tell me about anything urgent.", { every: "minutes", minutes: 120 }, { paused: true }),
  ],
  otto: [routine("Supplier prices", "See whether a supplier changed a price.", { every: "minutes", minutes: 60 })],
  pip: [routine("Tomorrow's plan", "Tell me what tomorrow looks like.", { every: "minutes", minutes: 150 })],
};

// ---- Mates Cloud: its own mates, on models, behind a sign-in.
const macMates = mates, inCloud = q.get("cloud") ?? (fresh ? "out" : "in");
const cloudMate = (id: string, name: string, face: string, model: string, job: string, more: Partial<Mate> = {}) => mate(id, name, face, { home: "cloud", can: CLOUD, template: null, job, model, ...more });
const cloudMates: Mate[] = stranger ? [] : [
  cloudMate("nora", "Nora", "koala:blue", "casuro/auto", "Answer the questions that come in through the shop's contact form, and ask me about anything with a price in it.", { status: "waiting", doing: "Waiting for you", since: now - 9 * MIN }),
  cloudMate("theo", "Theo", "elephant:green", "anthropic/claude-opus-5", "Keep the market calendar up to date and book our pitches.", { effort: "high", context: { used: 48_000, of: 200_000 }, status: "working", doing: "Reading harbourmarket.example", since: now - 2 * MIN }),
  cloudMate("ivy", "Ivy", "red-panda:orange", "openai/gpt-5.6-sol", "Read the reviews every morning and tell me what people say.", { unread: true }),
  cloudMate("sam", "Sam", "penguin:purple", "z-ai/glm-5.2-air", "Look after orders to our suppliers.", { modelOff: { id: "z-ai/glm-5.2-air", name: "GLM 5.2 Air", provider: "z-ai" } }),
];
/** The other workspace, empty at first. */
const otherMates: Mate[] = [];
const cloudNeeds: Need[] = [
  { id: "c1", mateId: "nora", at: now - 9 * MIN, kind: "approve", title: "Press \u201cSend\u201d", site: "mail.google.com", why: "They asked for a price, and this is the one you gave last week.", fields: [{ label: "To", value: "events@willowhall.example" }, { label: "Subject", value: "Cake for forty people" }, { label: "Message", value: "Hello Priya,\n\nThe lemon cake for forty is $185, delivered to the hall before noon.\n\nShall I put it in the book for Saturday the 16th?\n\nLena\nCorner Bakery" }] },
  { id: "c2", mateId: "nora", at: now - 8 * MIN, kind: "question", title: "Which Saturday is the hall booked for?" },
];
Object.assign(chats, {
  nora: [item("user", "Anything new in the contact form?", 34), item("step", "Opened the contact form", 33), item("step", "Read 3 new messages", 32), item("mate", "Three new ones. Two ask about opening hours over New Year, and I answered those.\n\nWillow Hall wants a **cake for forty people** on the 16th. I have a reply ready with your price from last week.", 10)],
  theo: [item("user", "Is there a pitch left at the harbour market in February?", 2), item("step", "Opened harbourmarket.example", 1.6), item("step", "Read the February dates", 0.9)],
  ivy: [item("user", "", 95, { routine: "Morning reviews" }), item("step", "Read 6 new reviews", 94), item("mate", "Six new reviews, five of them with five stars. People love the **rye loaf**.\n\nOne person waited fifteen minutes on Sunday. A short reply would help, shall I draft it?", 93), item("user", "Say thanks to this one", 60, { reply: { id: "", kind: "mate", text: "Day 13: four new reviews, all kind. The most loved was the rye loaf." } }), item("mate", "Done, the thank you is on their review.", 58)],
});
/** What was said before, a page at a time. */
const before: Record<string, Item[]> = { ivy: Array.from({ length: 40 }, (_, i) => i % 2 ? item("mate", `Day ${20 - (i >> 1)}: four new reviews, all kind. The most loved was the ${["rye loaf", "almond croissant", "plum cake"][i % 3]}.`, 1600 + (40 - i) * 700) : item("user", "", 1601 + (40 - i) * 700, { routine: "Morning reviews" })) };
Object.assign(routines, { ivy: [routine("Morning reviews", "Read the new reviews and sum them up.", { every: "day", at: "08:00" })], theo: [routine("Pitch watch", "See whether a pitch came free.", { every: "minutes", minutes: 240 })] });
const drawing = (inside: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36">${inside}</svg>`)}`;
/** One organization has a logo and the other has none. */
const LOGOS: Record<string, string> = q.has("bare") ? {} : { w1: drawing('<rect width="36" height="36" fill="#feb300"/><circle cx="18" cy="18" r="9" fill="#fff"/>') };
const account: Account = { userId: "u1", name: "Lena Brandt", email: "lena@cornerbakery.example", picture: q.has("bare") ? null : drawing('<rect width="36" height="36" fill="#9cc3e6"/><circle cx="18" cy="14" r="7" fill="#f3d3bd"/><path d="M4 36a14 13 0 0 1 28 0z" fill="#2f4a6d"/>'), workspace: "Corner Bakery", workspacePicture: LOGOS.w1 ?? null, workspaceId: "w1", admin: isAdmin, workspaces: [{ id: "w1", name: "Corner Bakery" }, { id: "w2", name: "Harbour Market Group" }], credits: inCloud === "broke" ? "0 credits left" : "12,400 credits left", callsOff: q.has("nocalls") ? "Voice calls need an OpenAI key on your server." : null, blocked: inCloud === "broke" ? "Out of credits" : null };
if (inCloud === "new") Object.assign(account, { workspace: "", workspacePicture: null, workspaceId: "", workspaces: [], credits: null, blocked: "Your account has no organization yet. Open Mates Cloud to make one", retry: true });
if (inCloud === "held") Object.assign(account, { workspace: "Default organization", workspacePicture: null, workspaces: [{ id: "w1", name: "Default organization" }], credits: "0 credits left", blocked: "Finish signing up to start", step: "Finish" });
/** ?own: nine models of each of forty makers, all but the first two of them older ones. */
const MANY = ["anthropic", "openai", "google", "z-ai", "x-ai", "moonshotai", "qwen", "meta", "deepseek", "mistralai", "minimax", "nvidia", "cohere", "amazon", ...Array.from({ length: 26 }, (_, i) => `maker-${i + 1}`)].flatMap((provider) => Array.from({ length: 9 }, (_, i) => {
  const [id, name] = provider === "anthropic" ? [["claude-sonnet-5.6", "Claude Sonnet 5.6"], ["claude-opus-5.6", "Claude Opus 5.6"]][i] ?? [`claude-${i}`, `Claude ${9 - i}`] : [`model-${9 - i}`, `${provider[0].toUpperCase()}${provider.slice(1)} ${9 - i}`];
  return { id: `${provider}/${id}`, name, provider, efforts: efforts("low medium high"), ...(i > 1 ? { older: true as const } : {}) };
}));
const cloud: State["cloud"] = {
  link: inCloud === "out" ? "signed-out" : inCloud === "ended" ? "ended" : inCloud === "offline" ? "offline" : inCloud === "late" ? "connecting" : "ready", account: inCloud === "out" ? null : account,
  ...(q.has("own") ? { server: { name: "Home server", url: "https://mates.example.com", own: true } } : {}),
  models: q.has("own") ? MANY : ([["casuro/auto", "Mates Auto"], ["z-ai/glm-5.3-flash", "GLM 5.3 Flash"], ["google/gemini-3.7-flash", "Gemini 3.7 Flash"], ["openai/gpt-5.6-sol", "GPT-5.6 Sol"], ["x-ai/grok-4.6", "Grok 4.6"], ["moonshotai/kimi-k3", "Kimi K3"], ["qwen/qwen-3.8", "Qwen 3.8 2.4T"], ["meta/muse-spark-1.2", "Muse Spark 1.2"], ["anthropic/claude-opus-5", "Claude Opus 5"], ["anthropic/claude-sonnet-4.6", "Claude Sonnet 4.6"], ["anthropic/claude-haiku-4.5", "Claude Haiku 4.5"]] as const).map(([id, name]) => ({ id, name, provider: id.split("/")[0], efforts: id === "casuro/auto" ? [] : efforts("low medium high") })),
};
const apps = createApps({ changed: () => changed(), item: (id, item) => onItem.say(id, item), cover: (...a) => cover(...a) });
const projects = createProjects({ changed: () => changed(), picture: account.picture });
const state: State = { notifications: { mode: "all", ...(q.has("blocked") ? { blocked: true as const } : {}) }, speech: q.has("speech") ? { voices: ["Harper", "Everly", "Miles", "Maeve"].map((name) => ({ id: name.toLowerCase(), name })), kept: !["fetch", "offline"].includes(q.get("speech")!) } : undefined, mac: "Lena\u2019s MacBook Air", mates, needs, agents: PLANS[plans], agentModels, cloud, apps: null, projects: null, outside: null, wingmate: { on: "claude", model: "opus", autopilot: true, text: { size: "medium", stay: 10 }, models: [{ id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra" }, { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5" }] } };
let late = inCloud === "late", signing = 0;
if (late) setTimeout(() => { late = false; cloud.link = "ready"; changed(); }, 3000);
/** The state as both homes have it. */
function fill() {
  const there = !cloud.account || late ? [] : account.workspaceId === "w1" ? cloudMates : otherMates;
  // Out of reach, its mates are as last seen and at nothing; signed out, they ask for nothing either.
  const ended = !!cloud.account && (cloud.link === "ended" || cloud.link === "signing-in"), away = ended || cloud.link === "offline";
  const all = [...macMates, ...(away ? there.map((m): Mate => ({ ...m, status: "idle", doing: null })) : there)];
  for (const m of all) m.removes = m.sides;
  Object.assign(state, { mates: all, needs: ended ? [] : needs.filter((x) => all.some((m) => m.id === x.mateId)).sort((a, b) => a.at - b.at), apps: late ? null : stranger || (fresh && !cloud.account) ? [] : cloud.account ? apps.rows() : apps.rows()?.filter((a) => a.where === "mac") ?? null, projects: stranger ? cloud.account && [] : cloud.account && !late ? (account.workspaceId === "w1" ? projects.rows() : []) : null, outside: cloud.account && !late ? outsideKinds() : null });
}
const built = q.get("app") && { building: "waitlist", waiting: "tasting", ready: "shifts", live: "orders", failed: "allergens", deleted: "none" }[q.get("app")!];
if (built) chats.june = [
  item("user", "Our guests ask for this every week. Can you make a small app for it?", 14), item("step", "Read your notes", 13.8), item("step", "Asked the builder", 13.6, { app: `app-${built}` }), item("step", "Told the builder about the weekend", 13.4, { app: `app-${built}` }),
  item("mate", "The builder has it, with what you told me about weekends. I'll look at it when it is done.", 13.2),
];
if (q.has("pair")) { routines.june = [{ ...routine("Week ahead", "List what is on next week.", { every: "day", at: "17:00" }), home: "mac" }, { ...routine("Venue replies", "See which venues answered.", { every: "minutes", minutes: 120 }), home: "cloud" }]; const june = macMates.find((m) => m.id === "june"); if (june) Object.assign(june, { sides: ["mac", "cloud"], can: { ...MAC, phone: true, clearChat: false } }); chats.june = [item("user", "Move Thursday's tasting", 60), item("mate", "Moved to 10:30, and everyone has said yes.", 58), item("note", "Now on Claude Code", 31), item("user", "What else is on Thursday?", 30), item("mate", "Only lunch at 13:00, which I kept free.", 29)]; }
// Nora's chat with a task for an outside agent in every state, and one that waits to be sent.
if (q.has("jobs")) {
  const job = (state: OutsideJob["state"], agent: string, kind: OutsideJob["kind"], title: string, more: Partial<OutsideJob> = {}, ago = 20): Item => item("job", title, ago, { job: { state, agent, kind, title, startedAt: now - 7.4 * MIN, task: `${title}\n\nWe need it by Friday. Prices in dollars, with a link to each page.`, ...more } });
  const pitches = "Harbour market, February:\n\n1. Sat 7 Feb - pitch 14, $85\n2. Sat 21 Feb - pitch 9, $95, has power\n\n**Pitch 9** is the better one.\nhttps://harbourmarket.example/pitches";
  chats.nora = [
    item("user", "Make a task on Spring market and give it to Grok Bot: find a pitch in February", 30), item("step", "Looked at your projects", 29.6), item("step", "Added a card: Find a pitch at the harbour market in February", 29.3), item("step", "Asked Grok Bot", 29), item("mate", "It is on the board. Say yes above the message box and Grok Bot gets it.", 28.5),
    job("completed", "Grok Bot", "grok_bot", "Find a pitch at the harbour market in February", { result: pitches }, 28.4),
    item("user", "", 24, { event: true }), item("mate", "Grok Bot found two. I would take pitch 9 on 21 February.", 23.8),
    item("user", "Give the others something to do too", 22), item("mate", "Done, five more tasks.", 21),
    job("working", "Grok Bot", "grok_bot", "Compare three card readers and their fees, and say which one is the cheapest for a stall that sells for $900 a day"),
    job("submitted", "Dots", "dots", "Sketch three stall signs"), job("submitted", "Muse", "muse", "Write a post about the rye loaf"),
    job("failed", "Grok Bot", "grok_bot", "Book the van for Saturday", { reason: "Grok Bot did not finish within an hour." }), job("rejected", "Scout", null, "Order 200 paper bags", { result: "I cannot place orders." }), job("canceled", "Muse", "muse", "Translate the menu"),
  ];
  const always = q.get("jobs") === "old" ? null : "Always allow";
  // The same on this Mac, where a task is put in the chat the moment it is sent: before the mate's own words.
  chats.mila = [
    item("user", "Make a task on Spring market and give it to Grok Bot: find a pitch in February", 30), item("step", "Looked at your projects", 29.6), item("step", "Asked Grok Bot", 29.3),
    job("completed", "Grok Bot", "grok_bot", "Find a pitch at the harbour market in February", { result: pitches }, 28.6), item("step", "Noted: a pitch for February", 28.55), item("mate", "It is on the board, and Grok Bot has it.", 28.5),
    item("user", "Grok Bot finished \"Find a pitch\".", 24, { event: true }), item("mate", "Grok Bot found two. I would take pitch 9 on 21 February.", 23.8),
    item("user", "And the card readers?", 22), item("step", "Asked Grok Bot", 21.5), job("working", "Grok Bot", "grok_bot", "Compare three card readers and their fees", {}, 21.2), job("failed", "Muse", "muse", "Write a post about the rye loaf", { reason: "Muse did not take it within a day." }, 21.1), item("mate", "Asked. I will tell you when it is back.", 21),
  ];
  needs = [{ id: "out-mac", mateId: "mila", at: now - MIN, kind: "approve", always, outside: { agent: "Grok Bot", kind: "grok_bot" }, title: "Send this task to Grok Bot?", fields: [{ label: "Message", value: "Ask the harbour market whether pitch 9 has power.\n\nWe need 2 kW." }, { label: "Seen by", value: "Your team, on the board Spring market" }] }];
  cloudNeeds.splice(0, cloudNeeds.length, { id: "approve:out", mateId: "nora", at: now - MIN, kind: "approve", always, outside: { agent: "Grok Bot", kind: "grok_bot" }, title: "Send this task to Grok Bot?", fields: [{ label: "Message", value: "Find out which bakeries near the harbour open before 7 on Sundays.\n\nFor each one I need:\n- the name and address\n- when it opens and closes\n- what a loaf of rye costs\n- whether it sells coffee\n\nLook at their own pages first, then at maps. Leave out chains.\n\nWrite the list as plain text, the closest to the harbour first, with a link for each.\n\nIf a page does not say, write that it does not say. Do not guess." }] });
}
if (!q.has("quiet")) needs = [...needs, ...cloudNeeds];
fill();

// ---- What was done, newest first.
let done: ActivityRow[] = q.get("activity") === "none" ? [] : ([
  ["done", "pip", 2.5, "Ask them for Friday", "I wrote to the oven service. They can come on Friday between 8 and 11."],
  ["routine", "ivy", 1.6, "Morning reviews", "Six new reviews, five of them with five stars. People love the rye loaf."],
  ["error", "pip", 2.4, "Sorry, go ahead", "Codex could not finish: you have reached your plan's limit until 14:00."],
  ["call", "nora", 3.2, "+1 415 555 0123", "Willow Hall asked whether the cake can come before noon. Nora said yes and took their number."],
  ["done", "nora", 0.2, "Anything new in the contact form?", "Three new ones. Two ask about opening hours over New Year, and I answered those."],
  ["routine", "mila", 25, "Unpaid invoices", "Three invoices are late. Hartley pays this week, so I would remind the other two."],
  ["done", "june", 27, "Move Thursday's tasting", "Moved to 10:30, and everyone has said yes."],
  ["done", "otto", 30, "Compare oat milk prices", "Northmill is the cheapest at $1.42 a litre, from 60 litres."],
  ["routine", "ivy", 49, "Morning reviews", "Nothing new since yesterday."],
  ["error", "ivy", 73, "Morning reviews", "The review site did not open."],
] as const).map(([kind, mateId, ago, title, text]) => ({ id: id(), at: now - ago * HOUR, kind, mateId, title, text }));
for (let i = 0; done.length && i < 40; i++) done.push({ id: id(), at: now - (96 + i * 11) * HOUR, kind: "routine", mateId: "ivy", title: "Morning reviews", text: `${(i % 5) + 1} new reviews, all kind.` });
/** Of the mates there are, as in the app. */
const doneNow = () => done.filter((r) => state.mates.some((m) => m.id === r.mateId)).sort((a, b) => b.at - a.at);
const did = (row: Omit<ActivityRow, "id" | "at">) => { done = [{ id: id(), at: Date.now(), ...row }, ...done]; onActivity.say(); };

// ---- What the plans have used. ?usage=wrong (one not read yet, one that failed) | old | error (old numbers beside it) | none | plan (a cloud plan with no limit to show) | low (nearly used up) | little (under 1%) | setup (Grok is not here, then signed out, then there, a look each)
const usageCase = q.get("usage"), grokSetup: PlanUsage["setup"][] = usageCase === "setup" ? ["install", "signIn"] : [];
function usageNow(): PlanUsage[] {
  const t = Date.now(), DAY = 24 * HOUR;
  if (usageCase === "none") return [];
  const of = 50_000, left = inCloud === "broke" ? 0 : usageCase === "low" ? 4_150 : usageCase === "little" ? 49_800 : 12_400, resetsAt = t + 11 * DAY + 5 * HOUR;
  const plan: PlanUsage = { id: "cloud", name: cloud.server?.name ?? "Mates Cloud", plan: usageCase === "plan" ? "Enterprise" : "Team", at: t, url: "https://app.getmates.co/settings/usage", windows: [], ...(usageCase === "plan" ? {} : { main: 0, windows: [{ label: "Billing period", used: 100 - (left / of) * 100, resetsAt }], credits: { left, of, resetsAt } }) };
  const there = cloud.account ? [plan] : [];
  const at = usageCase === "old" || usageCase === "error" ? t - 3 * HOUR : t;
  const claude: PlanUsage = { id: "claude", name: "Claude", plan: "Max", at, main: 1, windows: [{ label: "5h", used: 12, resetsAt: t + 2 * HOUR + 14 * MIN }, { label: "Weekly", used: 34, resetsAt: t + 5 * DAY + 3 * HOUR }, { label: "Weekly Opus", used: 21, resetsAt: t + 5 * DAY + 3 * HOUR }] };
  const codex: PlanUsage = { id: "codex", name: "ChatGPT", plan: "Plus", at, main: 0, windows: [{ label: "5h", used: 92, resetsAt: t + 48 * MIN }, { label: "Weekly", used: 81, resetsAt: t + 2 * DAY + 2 * HOUR }] };
  if (usageCase === "wrong") return [{ id: "claude", name: "Claude", windows: [] }, { id: "codex", name: "ChatGPT", windows: [], error: "Codex did not answer. Try again in a minute." }, ...there];
  if (usageCase === "error") codex.error = "Codex did not answer. Try again in a minute.";
  const grok: PlanUsage = grokSetup.length ? { id: "grok", name: "Grok", windows: [], setup: grokSetup[0] } : { id: "grok", name: "Grok", at, main: 0, windows: [{ label: "Weekly", used: 58, resetsAt: t + 3 * DAY + 6 * HOUR }] };
  const sent: PlanUsage[] = there.length ? [{ id: "dots", name: "Dots", windows: [], tasks: 12 }, { id: "muse", name: "Muse", windows: [], tasks: 5 }] : [];
  return [...[claude, codex].filter((p) => state.agents?.[p.id as Agent].ok), grok, ...sent, ...there];
}

type Off = () => void;
function channel<A extends unknown[]>() {
  const all = new Set<(...a: A) => void>();
  return { on: (cb: (...a: A) => void): Off => { all.add(cb); return () => { all.delete(cb); }; }, say: (...a: A) => all.forEach((cb) => cb(...copy(a))) };
}
let hear: (news: Spoken) => void = () => {}, spoken = ""; // not a `channel`: what goes through one is copied as text, and sound is none
const onState = channel<[State]>(), onCleared = channel<[string]>(), onOpen = channel<Parameters<Parameters<Api["onOpen"]>[0]>>(), onItem = channel<[string, Item]>(), onNotes = channel<[string, string]>(), onRoutines = channel<[string, Routine[]]>(), onPage = channel<[string, Page]>(), onUsage = channel<[PlanUsage[]]>(), onActivity = channel<[]>(), onAsk = channel<[string, Login | null]>(), onMac = channel<[Wingmate | null]>(), onReport = channel<[]>();
const DEV_LOG = ["2026-12-28T08:14:02.118Z the sign-in could not be checked (503)", "2026-12-28T09:40:51.402Z Claude stopped unexpectedly (SIGKILL)", "2026-12-28T09:40:51.409Z claude could not finish a turn", "2026-12-29T07:02:13.077Z the window's page: TypeError \"Cannot read properties of undefined (reading 'mates')\" at index-Dk2x9.js:41:1180 < index-Dk2x9.js:8:44021", "2026-12-29T07:15:36.650Z the update could not be fetched (ENOTFOUND)"].join("\n") + "\n";
let wingmate: Wingmate = { on: false, shortcut: true };
let lessons: Lesson[] = q.get("lessons") === "none" ? [] : [
  { id: "notes", title: "Make a checklist in Notes", description: "Your first list with boxes to tick.", body: "1. Open the Notes app\n\n   It is done when a window of the Notes app is in front.\n2. Make a new note\n\n   The button is a square with a pencil. It is done when an empty note is open.\n3. Type a title for your list, then press Return\n\n   It is done when the first line has a title.\n4. Turn on a checklist and add two things to it\n\n   The button is a round tick with lines beside it.", steps: 4, updatedAt: Date.now() - 7 * 60_000 },
  { id: "till", title: "Close the till in the evening and send the day\u2019s figures to the accountant, with the receipts", description: "", body: "1. Open Numbers", steps: 1, updatedAt: Date.now() - 2 * 86_400_000 },
];
let sharedLessons = ["till"];
const FOUND = { title: "Put a picture in an email", description: "For the weekly offer that goes to the caf\u00e9s.", body: "1. Open Mail\n2. Press New Message\n3. Drag the picture from the desktop into the message\n4. Choose Medium under Image Size, so that it is not too large to send\n5. Write the address and press Send" };
let textSize: TextSize = "default", atLogin = false;
const onTextSize = channel<[TextSize]>();
const changed = () => { fill(); onState.say(state); };
// ?update=none | checking | downloading | ready | waiting (for mates) | failed | newest
const update = q.get("update") ?? "none";
const NEWS = { version: "0.0.2", title: "Your board, one click away", text: "The new icon at the bottom of the sidebar opens your board.", url: "https://mates.example/changelog/0-0-2" };
state.update = update === "newest" ? { state: "none", newest: true } : update === "none" || update === "checking" ? { state: update } : { version: "0.0.2", notes: NEWS, ...(update === "waiting" ? { state: "ready", waiting: true } : { state: update as "ready" }) };
const find = (mateId: string) => { const m = [...macMates, ...cloudMates, ...otherMates].find((x) => x.id === mateId); if (!m) throw new Error("There is no such mate."); return m; };
const put = (mateId: string, i: Item) => { chats[mateId] = [...(chats[mateId] ?? []).filter((x) => x.id !== i.id), i]; onItem.say(mateId, i); };
const add = (mateId: string, kind: Item["kind"], text: string, more: Partial<Item> = {}) => put(mateId, { id: id(), at: Date.now(), kind, text, ...more });

// ---- One mate on both sides: it is made there with the first message after the pick, with a line where it changed.
const spoke: Record<string, string> = {};
const label = (m: Mate) => (m.home === "cloud" ? "Mates" : m.agent === "claude" ? "Claude Code" : "Codex");
const canOn = (m: Mate, home: Mate["home"]): Can => ({ ...(home === "mac" ? MAC : CLOUD), phone: m.sides.includes("cloud"), notes: m.sides.includes("mac"), files: m.sides.includes("mac"), known: m.sides.includes("mac"), clearChat: !m.sides.includes("cloud") });

// Casuro out of reach: June's Mac stands in for it, or first waits for the person to say so. Back, she goes back to it, but not under words in her box.
const writing = new Set<string>(), side = (m: Mate, to: Partial<Mate> & { home: Home }) => Object.assign(m, { away: undefined, held: undefined, model: to.home === "cloud" ? cloud.models[0].id : undefined, effort: undefined, can: canOn(m, to.home) }, to);
const goBack = () => { if (cloud.link === "ready") for (const m of macMates) if ((m.away || m.held) && !writing.has(m.id) && m.status === "idle") side(m, { home: "cloud" }); };
const pair = q.get("pair"), june = pair ? macMates.find((m) => m.id === "june") : undefined;
if (june) {
  if (pair === "away" || pair === "held") { if (cloud.link === "ready") cloud.link = "offline"; side(june, pair === "away" ? { home: "mac", away: "cloud" } : { home: "cloud", held: true }); }
  if (pair === "sending") { cloud.link = "offline"; side(june, { home: "cloud" }); chats.june.push(item("user", "Book the small room for the tasting, please", 1, { sending: true })); }
  if (pair === "macs") {
    side(june, { home: "cloud" });
    chats.june.push(item("user", "Did the florist write back?", 20, { on: "Studio Mac mini" }), item("mate", "Yes, at noon. The **winter wreaths** are ready on Tuesday, and she asks for a time to bring them.", 19, { on: "Studio Mac mini" }),
      item("user", "Tuesday at 9", 12), item("mate", "Told her. She brings six of them at 9:00.", 11), item("mate", "She confirmed, and the invoice is in your inbox.", 5, { on: "Studio Mac mini" }));
  }
  fill();
}

const allows = (host: Host, home: Home) => host === "dynamic" || host === home;
const ONLY = { mac: "This mate runs only on this Mac. Change its host first.", cloud: "This mate runs only in Mates Cloud. Change its host first." };
/** A dynamic one made here gets its Casuro side a moment later, or once somebody signs in. */
const due = new Set<Mate>();
function second() { if (cloud.account) for (const m of due) { due.delete(m); if (macMates.includes(m)) { m.sides = ["mac", "cloud"]; m.can = canOn(m, m.home); } } }

const turns = new Map<string, number[]>();
function turn(mateId: string) {
  const m = find(mateId), later = (ms: number, f: () => void) => turns.get(mateId)!.push(window.setTimeout(f, ms));
  turns.set(mateId, []);
  m.status = "working"; m.doing = "Thinking"; m.since = Date.now(); changed();
  const steps = ["Opened calendar.google.com", "Read this week", "Read next week", "Checked two time zones"];
  steps.forEach((s, i) => later(1200 * (i + 1), () => { add(mateId, "step", s); m.doing = s; changed(); }));
  later(6400, () => { add(mateId, "mate", "Done. **Tuesday at 10:00** and **Wednesday at 14:30** both work, and I kept lunch free."); m.unread = true; did({ kind: "done", mateId, title: chats[mateId].filter((i) => i.kind === "user").pop()?.text ?? "", text: "Tuesday at 10:00 and Wednesday at 14:30 both work, and I kept lunch free." }); end(mateId); });
}
function end(mateId: string) {
  turns.get(mateId)?.forEach(clearTimeout); turns.delete(mateId);
  const m = find(mateId), waiting = (chats[mateId] ?? []).filter((i) => i.queued);
  if (waiting.length) { waiting.forEach(({ queued: _, ...i }) => put(mateId, { ...i, at: Date.now() })); turn(mateId); return; }
  m.status = needs.some((x) => x.mateId === mateId) ? "waiting" : "idle"; m.doing = null; m.since = null; changed();
}

// Drawn over everything, as the real page is, so a mistake in its place or in hiding it shows here too.
const native = document.createElement("div");
native.id = "stand-in-page";
Object.assign(native.style, { position: "fixed", zIndex: "2147483647", display: "none", overflow: "hidden", borderRadius: "10px", background: "#fff", color: "#222", font: "14px system-ui", padding: "24px", boxSizing: "border-box" });
/** The first page of an app, for one that has it. */
const WAITLIST = `<div style="height:100%;background:#fff8ec;color:#3b2a14;padding:28px 24px;box-sizing:border-box;font:14px/1.45 -apple-system,system-ui">
<div style="font-size:12px;opacity:.65">Corner Bakery</div><div style="font-size:25px;line-height:1.2;font-weight:650;letter-spacing:-.02em;margin:6px 0 18px">Saturday waitlist</div>
<div style="display:flex;justify-content:space-between;background:#f6e7cd;border-radius:12px;padding:12px 14px;margin-bottom:20px"><span>Waiting now</span><b>6 tables, 25 min</b></div>
${[["Name", "Priya"], ["Mobile", "555 0142"], ["People", "4"]].map(([l, v]) => `<div style="font-size:12px;margin-bottom:5px;opacity:.75">${l}</div><div style="background:#fff;border:1px solid #e8d6b8;border-radius:10px;padding:9px 12px;margin-bottom:14px">${v}</div>`).join("")}
<div style="background:#3b2a14;color:#fff8ec;border-radius:10px;padding:11px;text-align:center;font-weight:600;margin-top:6px">Join the list</div></div>`;
function cover(rect: Rect | null, title: string, body: string) {
  native.style.display = rect && rect.width && rect.height ? "block" : "none";
  if (!rect) return;
  Object.assign(native.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  native.style.padding = title === "Weekend waitlist" ? "0" : "24px";
  if (title === "Weekend waitlist") { native.innerHTML = WAITLIST; return; }
  native.innerHTML = "<h1 style='font-size:22px;margin:0 0 12px'></h1><p style='white-space:pre-wrap;line-height:1.5'></p>";
  native.children[0].textContent = title; native.children[1].textContent = body;
}
const pages: Record<string, Page> = {
  mila: { url: "https://mail.google.com/mail/u/0/#inbox?compose=new", title: "Inbox", loading: false, canBack: true, canForward: false },
  otto: { url: "https://www.northmill.example/organic/flour", title: "Flour", loading: true, canBack: true, canForward: false },
};
const page = (mateId: string) => (pages[mateId] ??= { url: "", title: "", loading: false, canBack: false, canForward: false });
let logins: Login[] = q.get("logins") === "none" ? [] : [{ site: "calendar.google.com", username: "hello@sunrisebakery.example" }, { site: "northmill.example", username: "sunrise-bakery" }, { site: "trello.com", username: "naomi" }, { site: "orders.wholesale-packaging-and-paper-supplies.example", username: "accounts-payable.sunrise-bakery-and-coffee@sunrisebakery.example" }];
const asking = new Map<string, Login>();
let toAsk = q.has("login"), nextAsk: (() => void) | null = null;
function askFor(m: string, login: Login | null) { if (login) asking.set(m, login); else asking.delete(m); onAsk.say(m, login); }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const avatars = createAvatars(state, (made) => { const its = [...macMates, ...cloudMates, ...otherMates].filter((m) => m.avatar?.id === made.id); for (const m of its) m.avatar = made; if (its.length) changed(); });

const api: Api = {
  state: async () => { if (q.has("crash")) throw new Error("crash"); return copy(state); }, onState: onState.on,
  chat: async (m) => copy(chats[m] ?? []), onItem: onItem.on, onCleared: onCleared.on, onOpen: onOpen.on,
  async inView() {}, async setNotifications(mode) { state.notifications = { mode }; changed(); }, async openNotificationSettings() { state.notifications = { mode: "all" }; changed(); },
  async checkAgents() { const was = PLANS[plans]; grokSetup.shift(); state.agents = null; changed(); await wait(900); state.agents = was; changed(); },
  async installUpdate() {
    const update = state.update;
    if (update?.state === "ready") { state.update = update.waiting || !state.mates.some((m) => m.home === "mac" && m.status === "working") ? { state: "none" } : { ...update, waiting: true }; return changed(); }
    for (const next of [{ state: "checking" }, { state: "downloading", version: "0.0.2" }, { state: "ready", version: "0.0.2" }] as const) { state.update = next; changed(); await wait(1200); }
  },
  templates: async () => copy(TEMPLATES),
  async create(m) {
    const host = m.host ?? "dynamic";
    if (host !== "dynamic" && host !== m.home) throw new Error(ONLY[host]);
    if (m.home === "cloud" && !cloud.account) throw new Error("Sign in to Mates Cloud first.");
    const made = mate(id(), m.name, m.face, { avatar: m.avatar ? avatars.now(m.avatar) : null, voice: m.voice, host, job: m.job, template: m.template ?? null, createdAt: Date.now(), ...(m.home === "cloud" ? { home: "cloud", can: CLOUD, model: m.model ?? cloud.models[0].id, effort: m.effort } : { agent: m.agent, model: m.model, effort: m.effort, fast: m.fast }) }), list = m.home === "mac" ? macMates : account.workspaceId === "w1" ? cloudMates : otherMates;
    setTimeout(() => { list.push(made); changed(); }, 400); if (host === "dynamic" && m.home === "mac") { due.add(made); setTimeout(() => { second(); changed(); }, 1200); } return made.id; }, // the list comes after the answer, as in the app
  async update(m, { home: wanted, host, avatar, ...patch }) {
    const it = find(m), to = host ?? it.host, home = wanted ?? (to === "dynamic" || to === it.home ? undefined : to);
    if (to !== "dynamic" && home && !allows(to, home)) throw new Error(ONLY[to]);
    if (home === "mac" && it.home === "cloud" && !patch.agent && !it.sides.includes("mac")) throw new Error("Choose Claude or Codex.");
    if (home && home !== it.home) {
      if (home === "cloud" && !cloud.account) throw new Error("Sign in to Mates Cloud first.");
      spoke[m] ??= label(it);
      Object.assign(it, { home, model: undefined, effort: undefined, fast: undefined, can: canOn(it, home) });
      if (home === "cloud") it.model = cloud.models[0].id;
    }
    if (to === "dynamic" && it.host !== "dynamic" && !it.sides.includes("cloud")) { due.add(it); setTimeout(() => { second(); changed(); }, 800); }
    if (to !== "dynamic") due.delete(it);
    if (home) delete it.away;
    Object.assign(it, patch, { host: to }); if (avatar !== undefined) it.avatar = avatar ? avatars.now(avatar) : null;
    if (patch.agent && !("model" in patch)) delete it.model;
    const list = it.home === "mac" ? agentModels[it.agent].models : cloud.models, now = list.find((x) => (it.model ? x.id === it.model : "default" in x));
    if (!now?.efforts?.some((e) => e.id === it.effort)) delete it.effort;
    if (!now || !("fast" in now)) delete it.fast;
    changed();
  },
  async remove(m) { const mine = find(m); for (const list of [macMates, cloudMates, otherMates]) if (list.includes(mine)) list.splice(list.indexOf(mine), 1); needs = needs.filter((x) => x.mateId !== m); changed(); },
  async send(m, text, more) {
    if (find(m).held) throw new Error("Mates was in the middle of this.");
    if (text === "fail") throw new Error("Error invoking remote method 'send': Error: The message could not be kept: the disk is full.");
    const it = find(m), before = spoke[m];
    if (before && before !== label(it)) add(m, "note", `Now on ${label(it)}`);
    if (before) { spoke[m] = label(it); if (!it.sides.includes(it.home)) { it.sides = ["mac", "cloud"]; it.can = canOn(it, it.home); changed(); } }
    const busy = it.status !== "idle", to = chats[m]?.find((i) => i.id === more?.replyTo && (i.kind === "user" || i.kind === "mate"));
    add(m, "user", text, { ...(busy ? { queued: true } : {}), ...(to ? { reply: { id: to.id, kind: to.kind as "user" | "mate", text: to.text.slice(0, 2000) } } : {}) });
    if (!busy) turn(m);
  },
  mateShare: {
    async get(m) { await wait(200); if (isOut()) throw new Error("Sign in to share this mate."); const it = find(m), text = copyOf(it); return { text, start: q.has("share") ? text.replace("## Routines", "- Office hours are on Tuesdays\n\n## Routines") : sharedMates.get(m) ?? text, shared: sharedMates.has(m) }; },
    async copy(m, text) { await wait(300); sharedMates.set(m, text); console.log("copied", `https://app.example.com/mate/${m}`); },
    async prepare(m, text) { await wait(200); console.log("prepared", m, text.length); },
    async stop(m) { await wait(300); sharedMates.delete(m); },
  },
  async standIn(m) { const it = find(m); if (it.held) side(it, { home: "mac", away: "cloud" }); changed(); },
  async drafting(m, has) { if (has) writing.add(m); else { writing.delete(m); setTimeout(() => { goBack(); changed(); }, 0); } },
  async stop(m) { await wait(300); needs = needs.filter((x) => x.mateId !== m); add(m, "note", "Stopped."); end(m); },
  async seen(m) { find(m).unread = false; changed(); },
  speech: {
    async start({ id }) {
      const how = q.get("speech"), going = async (ms: number) => { await wait(ms); return spoken === id; };
      spoken = id;
      if (how === "slow") return;
      if (how === "offline") { if (await going(500)) hear({ id, error: "The voice could not be downloaded: this Mac is offline." }); return; }
      if (how === "fetch") for (let i = 0; i <= 50; i++) { if (!(await going(100))) return; hear({ id, progress: i / 50 }); if (i === 50) { q.set("speech", ""); state.speech!.kept = true; changed(); } }
      if (!(await going(400))) return;
      for (let i = 0; i < 20; i++) { hear({ id, sampleRate: 24_000, pcm: new Float32Array(6000) }); if (!(await going(200))) return; }
      hear({ id, end: true });
    },
    async stop(id) { if (spoken === id) spoken = ""; },
    async remove() { spoken = ""; q.set("speech", "fetch"); state.speech!.kept = false; changed(); },
    onSpeech: (cb) => { hear = cb; return () => { hear = () => {}; }; },
  },
  async clearChat(m) { chats[m] = []; onCleared.say(m); needs = needs.filter((x) => x.mateId !== m); end(m); },
  async answer(needId, reply) {
    const need = needs.find((x) => x.id === needId);
    if (!need) return;
    const yes = "yes" in reply ? reply.yes : reply.answer !== "no";
    needs = needs.filter((x) => x.id !== needId);
    if (need.kind === "question") { add(need.mateId, "mate", need.title); add(need.mateId, yes ? "user" : "note", reply.text || "Not answered."); }
    else add(need.mateId, "note", need.kind === "takeover" ? (yes ? "You handed the computer back." : "You did not take over the computer.") : `You said ${yes ? "yes" : "no"}: ${need.title}`);
    if (needs.some((x) => x.mateId === need.mateId)) changed(); else turn(need.mateId);
  },
  known: async (m) => copy(known[m] ?? []),
  async forget(m, it) { known[m] = (known[m] ?? []).filter((x) => x.site !== it.site || x.button !== it.button); },
  notes: async (m) => notes[m] ?? "",
  async saveNotes(m, text) { notes[m] = text; onNotes.say(m, text); },
  onNotes: onNotes.on,
  routines: async (m) => copy(routines[m] ?? []),
  async saveRoutine(m, r) {
    const list = (routines[m] ??= []), old = list.find((x) => x.id === r.id);
    const made = { ...(old ?? { id: id() }), nextAt: next(r.schedule), name: r.name, task: r.task, schedule: r.schedule, said: say(r.schedule), paused: r.paused ?? old?.paused ?? false, ...(find(m).sides.length > 1 ? { home: old?.home ?? find(m).home } : {}) };
    routines[m] = old ? list.map((x) => (x.id === r.id ? made : x)) : [...list, made];
    onRoutines.say(m, routines[m]);
  },
  async removeRoutine(m, r) { routines[m] = (routines[m] ?? []).filter((x) => x.id !== r); onRoutines.say(m, routines[m]); },
  async runRoutine(m, r) { const it = routines[m].find((x) => x.id === r)!; add(m, "user", it.task, { routine: it.name }); if (find(m).status === "idle") turn(m); },
  onRoutines: onRoutines.on,
  browser: {
    async show(m, rect) { const p = page(m); cover(rect, p.title || "No page", p.url); if (rect) onPage.say(m, p);
      if (rect && toAsk) {
        toAsk = false;
        const site = URL.canParse(p.url) ? new URL(p.url).hostname.replace(/^www\./, "") : "northmill.example", as = (username: string, at = site) => askFor(m, { site: at, username });
        setTimeout(() => (q.get("login") === "long" ? as("accounts-payable@sunrisebakery.example", "orders.wholesale-packaging-and-paper-supplies.example") : as("hello@sunrisebakery.example")), 300);
        if (q.get("login") === "two") { nextAsk = () => as("sunrise-bakery", "trello.com"); setTimeout(() => as("orders@sunrisebakery.example"), 3300); }
      } },
    async go(m, where) {
      const p = page(m);
      if (/^https?:/.test(where)) Object.assign(p, { url: where, title: new URL(where).hostname, canBack: true });
      p.loading = true; onPage.say(m, p); await wait(700); p.loading = false; native.children[0]?.replaceChildren(p.title); onPage.say(m, p);
    },
    page: async (m) => copy(page(m)), onPage: onPage.on,
  },
  logins: {
    async list() { await wait(200); if (q.get("logins") === "broke") throw new Error("The saved logins could not be read."); return copy(logins); },
    async remove(site) { await wait(200); logins = logins.filter((l) => l.site !== site); },
    async answer(m, save) { await wait(200); const it = asking.get(m); if (save && it) logins = [it, ...logins.filter((l) => l.site !== it.site)]; askFor(m, null); if (nextAsk) { setTimeout(nextAsk, 1000); nextAsk = null; } },
    onAsk: onAsk.on,
  },
  async older(m) { const part = before[m]?.splice(-10) ?? []; if (part.length) await wait(300); chats[m] = [...part, ...(chats[m] ?? [])]; part.forEach((i) => onItem.say(m, i));
    // As in the cloud: a reply names what it answers once that has been read.
    for (const i of chats[m]) { const to = i.reply && !i.reply.id && part.find((p) => p.kind === i.reply!.kind && p.text === i.reply!.text); if (to) onItem.say(m, Object.assign(i, { reply: { ...i.reply!, id: to.id } })); }
    return !!before[m]?.length; },
  async signIn() {
    const mine = ++signing;
    cloud.link = "signing-in"; changed(); await wait(q.has("slow") ? 60_000 : 1500);
    if (mine !== signing) throw new Error("The sign-in was stopped.");
    cloud.link = "connecting"; changed(); await wait(300); cloud.link = "ready"; cloud.account = account; second(); goBack(); changed();
  },
  async useServer(address, as) {
    await wait(300);
    if (address !== null && !/^[\w.-]+\.\w+$/.test(address.replace(/^https:\/\//, ""))) throw new Error("That is not a Mates server, or it is too old for this app.");
    const host = address?.replace(/^https:\/\//, "");
    if (host?.startsWith("old.") && !as) return "password";
    if (host && !as) { const mine = ++signing; await wait(6000); if (mine !== signing) return; }
    if (host && as?.password === "wrong") throw new Error("That email and password do not match.");
    signing++; if (host) account.workspace = account.workspaces[0].name = "My org"; Object.assign(cloud, host ? { link: "ready", account, server: { get name() { return account.workspace; }, url: `https://${host}`, own: true, ...(!host.startsWith("old.") && { browser: true as const }) } } : { link: "signed-out", account: null, server: undefined }); changed();
  },
  async takeStep() { await wait(1500); account.blocked = null; account.step = undefined; account.credits = "10,000 credits left"; changed(); },
  async makeOrganization() { Object.assign(cloud, { link: "connecting" }); changed(); await wait(1200); cloud.link = "ready"; account.retry = undefined; account.blocked = null; account.workspaces = [{ id: "w1", name: "Default organization" }]; await this.openWorkspace!("w1"); },
  async signOut(only) { signing++; if (only && cloud.account) return; cloud.link = cloud.account ? "ended" : "signed-out"; changed(); },
  async openWorkspace(w) { const to = account.workspaces.find((x) => x.id === w)!; account.workspaceId = w; account.workspace = to.name; account.workspacePicture = LOGOS[w] ?? null; changed(); },
  textSize: { get: async () => textSize, async set(size) { textSize = size; onTextSize.say(size); }, onSize: onTextSize.on },
  loginStart: { get: async () => atLogin, async set(on) { await wait(150); atLogin = on; } },
  wallpaper: async () => (await fetch("/dev-wallpaper")).json() as Promise<string | null>, // vite.config.ts
  async accountDeletion() {
    await wait(200);
    if (q.get("delete") === "plan") return { blocked: `${account.workspace} has a paid plan. Cancel it before deleting your account.`, removes: [account.workspace!], leaves: [] };
    return { blocked: null, removes: [account.workspaces[0].name], leaves: account.workspaces.slice(1).map((w) => w.name) };
  },
  async deleteAccount() { await wait(600); if (q.get("delete") === "broke") throw new Error("Your account may not be deleted yet. Check your connection and try again."); cloud.account = null; cloud.link = "signed-out"; changed(); },
  mac: { state: async () => wingmate, onState: onMac.on, async toggle() { wingmate = wingmate.live ? { on: false, shortcut: true } : { on: true, live: true, shortcut: true }; onMac.say(wingmate); }, async stop() { wingmate = { on: false, shortcut: true }; onMac.say(wingmate); }, async choose(on, model) { Object.assign(state.wingmate!, { on, model }); changed(); }, async setAutopilot(on) { state.wingmate!.autopilot = on; changed(); }, async setText(text) { Object.assign(state.wingmate!.text, text); changed(); },
    lessons: {
      onLessons: () => () => {}, onUnsent: () => () => {},
      async shared() { return [...sharedLessons]; },
      async share(which) { await wait(400); sharedLessons = [...new Set([...sharedLessons, which])]; console.log("copied", `https://app.example.com/lesson/${which}`); },
      async stopSharing(which) { await wait(300); sharedLessons = sharedLessons.filter((l) => l !== which); },
      async look(link) { await wait(500); if (!/^https:\/\/[^/]+\/lesson\/[\w-]+$/.test(link.trim())) throw new Error("This is not a link to a lesson."); if (/gone$/.test(link)) throw new Error("This lesson is no longer shared."); return { ...FOUND, steps: FOUND.body.split("\n").map((s) => s.replace(/^\d+\. /, "")) }; },
      async add(_link, { steps, ...found }) { await wait(200); const had = lessons.find((l) => l.id === "found"), made: Lesson = { ...found, id: "found", steps: steps.length, updatedAt: Date.now() }; lessons = had ? lessons.map((l) => (l === had ? made : l)) : [...lessons, made]; return { id: "found", list: copy(lessons) }; },
      async list() { if (q.get("lessons") === "broke") throw new Error("The lessons could not be opened."); return copy(lessons); },
      async save({ was: _, ...lesson }) { await wait(200); const steps = lesson.body.match(/^\d+[.)] /gm)?.length ?? 1, now = { ...lesson, steps, updatedAt: Date.now() }; lessons = lesson.id ? lessons.map((l) => (l.id === lesson.id ? { ...l, ...now } : l)) : [...lessons, { ...now, id: id() }]; return copy(lessons); },
      async file({ title, description, body }) { return `---\ntype: lesson\ntitle: ${title}\ndescription: ${description}\n---\n\n${body}\n`; },
      async read(text) { const of = (name: string) => text.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1] ?? ""; return { title: of("title"), description: of("description"), body: text.replace(/^---[\s\S]*?\n---\n/, "").trim() }; },
      async remove(gone) { lessons = lessons.filter((l) => l.id !== gone); return copy(lessons); },
      async start(which) { const l = lessons.find((x) => x.id === which)!; wingmate = { on: true, live: true, shortcut: true, phase: "listening", lesson: { title: l.title, at: 0, of: l.steps, do: l.body.split("\n")[0].replace(/^1\. /, "") } }; onMac.say(wingmate); },
    } },
  avatars: avatars.api, phone, settings: settingsApi(account, () => changed()),
  activity: {
    async get(cursor) { const all = doneNow(), from = Number(cursor ?? 0), rows = all.slice(from, from + 20); return copy({ rows, cursor: from + 20 < all.length ? String(from + 20) : null }); },
    onActivity: onActivity.on,
  },
  apps: apps.api, appSettings: apps.settings, projects: projects.api, openCall,
  usage: { get: async () => copy(usageNow()), async refresh() { await wait(900); onUsage.say(usageNow()); return copy(usageNow()); }, onUsage: onUsage.on },
  trouble: {
    async tell(e) { console.log("trouble", e.name); }, async ready() { if (q.has("report")) onReport.say(); }, onReport: onReport.on,
    async get() { return { canOpen: q.get("report") !== "save", log: q.get("report") === "empty" ? "" : DEV_LOG }; },
    async open(text) { if (q.get("report") === "fail") throw new Error("That is too long for an issue. Shorten it, or save it."); console.log("issue", text); }, async save() { return true; },
  },
  async openFiles() {}, async openLink(url) { console.log("open", url); },
};

export function install() {
  window.api = api;
  if (!fresh) remember.set(FIRST_RUN, "done");
  else for (const key of [FIRST_RUN, "mate", "panes", "agent", "home-to", "whats-new", ...remember.keys("runs-on"), ...remember.keys("draft:")]) remember.drop(key);
  document.body.append(native);
  if (q.has("lesson")) setTimeout(() => onOpen.say({ lessonLink: `https://app.example.com/lesson/${q.get("lesson") || "picture"}` }), 500);
  if (q.has("avatar")) void avatars.ready().then((made) => { find("june").avatar = avatars.now(made); changed(); });
  // For trying things from the console: what a mate does without being asked.
  Object.assign(window, { dev: { note(m: string, text: string) { notes[m] = text; onNotes.say(m, text); }, need(x: Need) { needs = [...needs, x]; find(x.mateId).status = "waiting"; changed(); }, open(to: Parameters<typeof onOpen.say>[0]) { onOpen.say(to); } } });
}
