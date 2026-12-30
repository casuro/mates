// The phone in the stand-in for the main process (dev-api.ts). Nothing is bought. The address picks the case:
//   ?phone=line (as given) |off|setup|locked|quiet|none|nocard|askcard|plan|upgrade|approval|asked|declined|refused|away
import type { Phone, PhoneApi, PhoneCall, PhoneCheck, PhoneLine } from "./types";

const q = new URLSearchParams(location.search).get("phone") ?? "line";
const MIN = 60_000, DAY = 1440 * MIN, now = Date.now(), wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const price = { cents: 500, interval: "monthly" as const, creditsPerMinute: 100 };
const lineOf = (phoneNumber: string, more: Partial<PhoneLine> = {}): PhoneLine => ({ phoneNumber, status: "active", releaseAt: null, ownerCallerNumber: null, verifying: false, hasPin: false, pinLockedUntil: null, ...more });

const said: Record<string, { speaker: "caller" | "mate"; text: string }[]> = {
  c1: [
    { speaker: "mate", text: "Corner Bakery, this is Ivy. How can I help?" },
    { speaker: "caller", text: "Hi, it's Dana from Riverside Cafe. I got your note about invoice 1042." },
    { speaker: "mate", text: "Hi Dana, thanks for calling. Is there anything on it that needs fixing?" },
    { speaker: "caller", text: "No, it's right. We're paying it on Friday. Could you also add two sourdough to Thursday's order?" },
    { speaker: "mate", text: "Two more sourdough on Thursday. I'll pass that on and send you a confirmation." },
  ],
  c2: [
    { speaker: "caller", text: "Did Hartley pay yet?" },
    { speaker: "mate", text: "Not yet. They wrote on Monday that it goes out this week. Shall I check again tomorrow?" },
    { speaker: "caller", text: "Yes, please." },
  ],
};
const calls: PhoneCall[] = [
  { id: "c1", direction: "inbound", role: "guest", otherParty: "+14155550142", startedAt: now - 95 * MIN, endedAt: now - 93 * MIN, seconds: 134, outcome: "message", summary: "Dana from Riverside Cafe pays invoice 1042 on Friday, and wants two more sourdough on Thursday.", reportState: "sent", transcriptLines: 5 },
  { id: "c2", direction: "inbound", role: "owner", otherParty: "+14155550118", startedAt: now - DAY, endedAt: now - DAY + MIN, seconds: 41, outcome: "answered", summary: "You asked whether Hartley & Sons paid. Not yet.", reportState: "sent", transcriptLines: 3 },
  { id: "c3", direction: "outbound", role: "guest", otherParty: "+14155550167", startedAt: now - 3 * DAY, endedAt: now - 3 * DAY + MIN, outcome: "missed", reportState: "failed", transcriptLines: 0 },
];

const LINES: Record<string, PhoneLine> = {
  line: lineOf("+14155550123", { ownerCallerNumber: "+14155550118", hasPin: true }), quiet: lineOf("+14155550123"),
  off: lineOf("+14155550123", { status: "releasing", releaseAt: now + 12 * DAY }), setup: lineOf("+14155550123", { status: "provisioning" }),
  locked: lineOf("+14155550123", { ownerCallerNumber: "+14155550118", hasPin: true, pinLockedUntil: now + 12 * MIN }),
};
const phones: Record<string, Phone> = {};
/** One mate has the case asked for; the others have no number. */
const of = (m: string): Phone => (phones[m] ??= {
  unavailable: q === "away" ? "Phone numbers are not available here." : null, line: m === "ivy" ? LINES[q] ?? null : null, price,
  ineligible: q === "plan" ? "A phone number needs a paid plan. Ask an admin to upgrade." : q === "upgrade" ? "A phone number needs a paid plan." : null,
  upgradeUrl: q === "plan" || q === "askcard" ? null : "https://app.getmates.co/settings/billing",
  request: q === "asked" || q === "declined" ? { id: "r1", status: q === "asked" ? "pending" : "declined", phoneNumber: "+14155550123", declineReason: q === "declined" ? "Not this month" : null } : null,
});
const callsOf = (m: string) => (m === "ivy" && q !== "quiet" ? calls : []);

const listeners = new Set<(m: string, p: Phone) => void>();
const change = (m: string, patch: Partial<Phone>) => { phones[m] = { ...of(m), ...patch }; listeners.forEach((l) => l(m, copy(phones[m]))); };
const patchLine = (m: string, patch: Partial<PhoneLine>) => { const { line } = of(m); if (line) change(m, { line: { ...line, ...patch } }); };
let card = q !== "nocard" && q !== "askcard";

export const phone: PhoneApi = {
  get: async (m) => copy(of(m)), onPhone: (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
  calls: async (m) => copy(callsOf(m)), onCalls: () => () => {},
  said: async (_, c) => { await wait(200); return copy(said[c] ?? []); },
  async check(): Promise<PhoneCheck> {
    await wait(700);
    if (!card) return { status: "no-card", canAddCard: q !== "askcard" };
    return { status: "ready", card: "Visa 4242", needsApproval: q === "approval", interval: "monthly", priceCents: 500, todayCents: 300, alsoDueCents: null, renewsAt: now + 18 * DAY };
  },
  async addCard() { await wait(400); card = true; },
  askAdminForCard: async () => { await wait(400); return { sent: true }; },
  async search(_, code) { await wait(500); return code === "999" ? [] : ["0123", "0151", "0174", "0188", "0196"].map((n, i) => ({ phoneNumber: `+1${code}555${n}`, locality: ["SAN FRANCISCO", "SAN RAFAEL", "DALY CITY", "SAN FRANCISCO", "OAKLAND"][i], region: "CA", nearby: i === 4 })); },
  async buy(m, { phoneNumber }) {
    await wait(q === "approval" ? 700 : 4000);
    if (q === "refused") throw new Error("Error invoking remote method 'phone.buy': Error: Your card was declined.");
    if (q === "approval") { change(m, { request: { id: "r2", status: "pending", phoneNumber, declineReason: null } }); return { status: "pending" }; }
    change(m, { line: lineOf(phoneNumber) }); return { status: "bought", phoneNumber, substituted: false };
  },
  cancelRequest: async (m) => change(m, { request: null }),
  async switchOff(m) { const releaseAt = now + 12 * DAY; patchLine(m, { status: "releasing", releaseAt }); return { releaseAt }; },
  async verify(m) { patchLine(m, { verifying: true }); setTimeout(() => patchLine(m, { verifying: false, ownerCallerNumber: "+14155550118" }), 15_000); return { code: "482913", expiresAt: Date.now() + 10 * MIN }; },
  forgetPhone: async (m) => patchLine(m, { ownerCallerNumber: null }),
  setPin: async (m) => { await wait(300); patchLine(m, { hasPin: true }); },
  clearPin: async (m) => patchLine(m, { hasPin: false }),
};
