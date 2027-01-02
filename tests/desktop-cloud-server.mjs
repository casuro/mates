// A stand-in for everything the desktop app's cloud place talks to: Clerk and the chat proxy behind one `fetch`, and a Convex client
// with the calls the app makes. The Flue client is the real one, so what it asks for and is given is the server's own protocol.

import { createHash } from "node:crypto";
import { getFunctionName } from "../apps/desktop/node_modules/convex/dist/esm/server/index.js";
import { ANSWERS } from "./desktop-cloud-edition.mjs";
import { moment } from "./desktop-quick-clock.mjs";

// The rules from their source, or with CLOUD_CLIENTS=built the one file the app reads (`bunx vite build -c vite.cloud.config.mts`).
const real = await import(process.env.CLOUD_CLIENTS === "built" ? "../apps/desktop/electron/cloud/clients.cjs" : "../apps/desktop/scripts/cloud-clients.mjs");
export const rules = real;
export const SERVER = { id: "cloud", appUrl: "https://app.test", convexUrl: "https://convex.test", clerkKey: `pk_test_${Buffer.from("clerk.test$").toString("base64")}` };
const jwt = (say, forMs) => `h.${Buffer.from(JSON.stringify({ say, exp: Math.floor((Date.now() + forMs) / 1000) })).toString("base64url")}.s`;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
export const until = async (check, what = "it") => { for (const end = performance.now() + 25_000; performance.now() < end;) { const v = await check(); if (v) return v; await moment(); } throw new Error(`waited too long for ${what}`); };

export function standIn() {
  const s = { asked: [], opened: [], alive: true, person: { id: "user_1", first_name: "Ada", last_name: "Lee", image_url: "https://img.test/a.png", primary_email_address_id: "e1", email_addresses: [{ id: "e1", email_address: "ada@example.com" }] } };

  // ---- Clerk ----
  let clients = 0, tokens = 0;
  function clerk(url, init) {
    const fields = new URLSearchParams(init.body || ""), auth = init.headers.authorization;
    if (init.method === "PUT") return json({ response: { sessions: [] } }, 200, { authorization: `client-${++clients}` });
    if (url.pathname === "/v1/client/hosted_auth") {
      if (!auth) return json({ errors: [{ code: "signed_out" }] }, 401);
      s.hosted = Object.fromEntries(fields);
      return json({ response: { url: `https://accounts.test/sign-in?for=${auth}` } });
    }
    if (url.pathname === "/v1/client" && init.method === "GET") return json({ response: { sessions: s.alive ? [{ id: "sess_1", status: "active" }] : [] } });
    if (url.pathname === "/v1/client") {
      const good = fields.get("rotating_token_nonce") === "nonce" && createHash("sha256").update(fields.get("code_verifier")).digest("base64url") === s.hosted.code_challenge;
      if (good) s.alive = true; // a new session, also after one that was signed out
      return json({ response: { sessions: good ? [{ id: "sess_1", user: s.person }] : [] } }, 200, { authorization: `${auth}-in` });
    }
    const on = /^\/v1\/client\/sessions\/sess_1\/(tokens|remove)(?:\/(.+))?$/.exec(url.pathname);
    if (!on || !s.alive) return json({ errors: [{ code: "resource_not_found" }] }, 404);
    if (on[1] === "remove") { s.alive = false; return json({ response: {} }); }
    return json({ jwt: jwt(`${on[2] || "session"}-${++tokens}`, 60_000) });
  }
  /** The address the browser would hand back. */
  s.back = (more = {}) => `ai.casuro.app://callback?${new URLSearchParams({ state: s.hosted.state, created_session_id: "sess_1", rotating_token_nonce: "nonce", ...more })}`;

  // Requests with nothing to tell yet: they are answered once there is something, or the line goes.
  const waiting = new Set(), wake = () => { for (const go of [...waiting]) go(); };
  let down = false;
  Object.defineProperty(s, "down", { get: () => down, set: (is) => { down = is; if (is) wake(); } });

  // ---- chats ----
  s.chats = {};
  const chatOf = (id) => (s.chats[id] ??= { there: false, messages: [], settlements: [], chunks: [], sends: [], keys: {}, repeats: [], lose: 0, cuts: false, changed: false, aborts: 0, refuse: null, copied: {} });
  let turns = 0;
  s.chat = {
    of: chatOf,
    /** The next `n` messages are taken and their answers are lost; `cut`: with the whole connection, so that nothing else tells of it. */
    lose: (id, n = 1, cut = false) => { Object.assign(chatOf(id), { lose: n, cuts: cut }); },
    /** The mate's settings changed since: a message sent again is a 409, though it was taken. */
    changed: (id, on = true) => { chatOf(id).changed = on; },
    /** What happens in a conversation, as the server streams it, and as a later read of it finds it. */
    add(id, ...chunks) {
      const c = chatOf(id);
      c.there = true;
      for (const chunk of chunks) {
        c.chunks.push({ conversationId: id, position: { batch: c.chunks.length + 1, index: 0 }, ...chunk });
        if (chunk.type === "message-appended") c.messages.push(chunk.message);
        if (chunk.type === "submission-settled") c.settlements.push({ submissionId: chunk.submissionId, outcome: chunk.outcome, error: chunk.error, timestamp: chunk.timestamp });
      }
      wake();
    },
    user: (id, text, sub, more = {}) => s.chat.add(id, { type: "message-appended", message: { id: `u-${sub}`, role: "user", purpose: "user", display: "visible", submissionId: sub, timestamp: new Date(Date.now()).toISOString(), parts: [{ type: "text", text, state: "done" }], ...more } }),
    /** A whole answer at once; `parts` as Flue has them. */
    answer: (id, sub, parts, more = {}) => s.chat.add(id, { type: "message-appended", message: { id: `a-${sub}`, role: "assistant", purpose: "assistant", display: "visible", submissionId: sub, timestamp: new Date(Date.now()).toISOString(), parts: typeof parts === "string" ? [{ type: "text", text: parts, state: "done" }] : parts, ...more } }),
    end: (id, sub, outcome = "completed", error) => s.chat.add(id, { type: "submission-settled", submissionId: sub, outcome, error, timestamp: new Date(Date.now()).toISOString() }),
  };
  async function flue(url, init, id, sub) {
    const c = chatOf(id), body = init.body ? JSON.parse(init.body) : null;
    if (init.method === "POST" && sub === "/abort") { c.aborts++; return json({ aborted: true }); }
    if (init.method === "POST") {
      // The same message again: taken once, and said so in one of two ways. As with the real one, that is looked at after the refusals of the proxy.
      if (c.refuse && (c.refuse.status !== 409 || !c.keys[body.idempotencyKey])) return json(c.refuse.body, c.refuse.status);
      const had = body.idempotencyKey && c.keys[body.idempotencyKey];
      if (had) {
        c.repeats.push({ ...body, submissionId: had });
        if (c.lose > 0) { c.lose--; throw new TypeError("no connection"); }
        return c.changed ? json({ error: { type: "submission_conflict", message: "Taken with another body.", meta: { submissionId: had } } }, 409) : json({ submissionId: had, streamUrl: `${url.origin}${url.pathname}`, offset: "0", uid: "u" }, 202);
      }
      do turns++; while (Object.values(s.chats).some((x) => x.sends.some((y) => y.submissionId === `sub-${turns}`))); // chats from before a restart have theirs
      const submissionId = `sub-${turns}`;
      if (body.idempotencyKey) c.keys[body.idempotencyKey] = submissionId;
      c.sends.push({ ...body, submissionId });
      c.copied[submissionId] = (s.macs[id] ?? []).map((i) => i.text); // what the mate could read when this came
      s.chat.user(id, body.body, submissionId);
      if (c.lose > 0) { c.lose--; if (c.cuts) s.reach(false); throw new TypeError("no connection"); }
      return json({ submissionId, streamUrl: `${url.origin}${url.pathname}`, offset: "0", uid: "u" }, 202);
    }
    if (!c.there) return json({ error: "not_found" }, 404);
    if (url.searchParams.get("view") === "history") {
      const limit = Number(url.searchParams.get("limit")) || 50, before = url.searchParams.get("before");
      const end = before ? Number(before.slice(1)) : c.messages.length, from = url.searchParams.get("from") ? Number(url.searchParams.get("from").slice(1)) : Math.max(0, end - limit);
      const page = { v: 1, conversationId: id, messages: c.messages.slice(from, end), before: from ? `c${from}` : null };
      return json(before ? page : { ...page, offset: String(c.chunks.length), incarnation: "1", settlements: c.settlements });
    }
    const at = Number(url.searchParams.get("offset"));
    if (c.chunks.length <= at && !init.signal?.aborted && !s.down) await new Promise((r) => {
      const go = () => { clearTimeout(timer); waiting.delete(go); init.signal?.removeEventListener("abort", go); r(); }, timer = setTimeout(go, 200);
      waiting.add(go); init.signal?.addEventListener("abort", go);
    });
    if (s.down) throw new TypeError("no connection");
    return json(c.chunks.slice(at), 200, { "stream-next-offset": String(c.chunks.length), "stream-up-to-date": "true" });
  }

  /** Refusals for a chat's `refuse`: none of them took the message. */
  s.refusals = { credits: { status: 402, body: { error: "Out of credits" } }, exists: { status: 409, body: { error: { type: "agent_instance_exists", message: "It is there already.", meta: { uid: "u" } } } } };

  /** How an app's computer answers when it is woken, and which were. */
  s.wakes = async () => ({ state: "running" });
  s.woken = [];
  s.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const headers = Object.fromEntries(new Headers(init.headers));
    s.asked.push({ url: url.href, method: init.method || "GET", headers });
    if (s.down) throw new TypeError("no connection");
    if (url.host === "img.test") return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    if (url.host === "clerk.test") return clerk(url, { ...init, headers });
    const lesson = /^\/api\/lesson\/([\w-]+)$/.exec(url.pathname);
    if (url.host === "app.test" && lesson) { const l = [...(s.lessons?.values() ?? []), ...s.othersLessons].find((x) => x.token === lesson[1]); return l ? json({ title: l.title, description: l.description, body: l.body }) : json({ error: "gone" }, 404); }
    const m = /^\/api\/flue\/(?:mates|apps)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!["app.test", "mates.own.test"].includes(url.host) || !m) throw new Error(`nobody answers at ${url.href}`);
    if (!headers.authorization?.startsWith("Bearer ") || headers["x-casuro-account"] !== "org1") return json({ error: "forbidden" }, 403);
    if (m[2] === "/preview") { s.woken.push(m[1]); const w = await s.wakes(m[1]); return json(w, w.state ? 200 : 502); }
    return flue(url, init, m[1], m[2] || "");
  };

  // ---- Convex ----
  s.mate = (id, more = {}) => ({ _id: id, _creationTime: 1000, name: id, instructions: "Chase quotes", shape: "koala", organizationId: "org1", ...more });
  // An app as `list` has it, and as `get` does.
  s.app = (id, more = {}) => ({ _id: id, name: id, slug: `${id}-app`, status: "draft", visibility: "private", updatedAt: 1000, liveReleaseNumber: null, coverUrl: null, mine: true, url: null, ...more });
  s.appView = (id, { app, session, releases = [], ...more } = {}) => ({ app: { _id: id, name: id, slug: `${id}-app`, status: "draft", ...app }, session: { _id: `s-${id}`, updatedAt: 1000, ...session }, releases, url: `https://${id}-app.casuro.test`, mate: null, ...more });
  s.apps = {};
  s.db = {
    "core/users/main:getUser": { _id: "u1", firstName: "Ada", lastName: "Lee", email: "ada@example.com" },
    "team/server:here": true,
    "core/organizations/index:listForUser": [{ _id: "org0", name: "Invited" }, { _id: "org1", name: "Lee and Sons" }],
    "core/organizations/utils:getSelectedAccount": ({ accountId }) => (accountId === "org1" ? { _id: "org1", name: "Lee and Sons" } : null),
    "mates/index:list": [s.mate("m1", { name: "Mia" }), s.mate("m2", { name: "Max", shape: "cercle" })],
    "mates/mac:models": [{ id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra" }, { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5" }],
    "mates/index:modelOptions": [{ id: "casuro/auto", label: "Auto-mate", provider: "casuro" }, { id: "old/model", label: "Old", provider: "old", unavailable: true }],
    "core/auth/index:isOrgAdmin": true,
    "mates/index:callsOff": null,
    "mates/index:spendStanding": { canSpend: true, blockedReason: null, available: 12_400 },
    "mates/approvals:pendingForOwner": [],
    "mates/requests:waitingOnMe": [],
    "mates/routines:list": [],
    "mates/projects:list": { projects: [] },
    "mates/board:givenToMe": { cards: [] },
    ...ANSWERS,
    "microApps/flag:enabled": false,
    "microApps/apps:list": [],
    "microApps/apps:get": ({ appId }) => s.apps[appId] ?? null,
    "microApps/builderModel:choice": null,
    // Its settings window.
    "microApps/apps:commits": { page: [], isDone: true, continueCursor: "" },
    "microApps/publicApps:launchState": ({ appId }) => (s.apps[appId] ? { visibility: s.apps[appId].app.visibility ?? "private", launch: null, takenDown: null, published: Boolean(s.apps[appId].app.liveReleaseId) } : null),
    "microApps/github:forApp": { configured: true, signedIn: false, repo: null },
    "microApps/secrets:listSecrets": [],
    "microApps/members:listMembers": [],
    "microApps/localWork:state": { commit: null, host: "cloud", claim: null, restores: true },
    "mates/workspace:getMine": { status: "off", sandboxId: undefined, updatedAt: 0 },
  };
  s.calls = []; s.lines = [];

  // ---- what was said on Macs (mates/macItems) ----
  s.macs = {}; // mate -> its items, in the order they came
  s.clientIds = {}; // the id a mate had on the Mac that asked for it -> its id here, or null once it was removed
  s.macChat = false;
  /** Whether the server has all that: one from before keeps to the handover in the message. */
  s.keepsMac = (on = true) => { s.macChat = on; s.tell("mates/index:list"); };
  /** Something said on another Mac. */
  s.saidOnMac = (id, deviceName, role, text, more = {}) => { const all = (s.macs[id] ??= []); all.push({ itemId: `${deviceName}-${all.length + 1}`, deviceId: `device-${deviceName}`, deviceName, at: Date.now(), role, text, ...more, seq: all.length + 1 }); s.tell("mates/macItems:list"); };
  // ---- what a mate does on this Mac (mates/macCalls) ----
  s.hands = true; // false: a server from before there was such a list
  s.steps = []; // each { id, mateId, op, args, status, ok, result, beats }
  /** The mate wants something done by the app `macId`. */
  s.step = (macId, mateId, op, args = {}) => { const c = { id: `call${s.steps.length + 1}`, macId, mateId, op, args: JSON.stringify(args), status: "waiting", beats: 0 }; s.steps.push(c); s.tell("mates/macCalls:waiting"); return c; };
  /** It was given up on, there. */
  s.giveUp = (c) => { c.status = c.status === "taken" ? "ended" : "gone"; s.tell("mates/macCalls:waiting"); };
  const hands = {
    "mates/macCalls:waiting": ({ macId }) => s.steps.filter((c) => c.macId === macId && ["waiting", "taken", "ended"].includes(c.status)).map(({ id, mateId, op, args, status }) => ({ id, mateId, op, args, status })),
    "mates/macCalls:take"({ id, macId }) { const c = s.steps.find((x) => x.id === id); if (c.macId !== macId || c.status !== "waiting") return false; c.status = "taken"; s.tell("mates/macCalls:waiting"); return true; },
    "mates/macCalls:beat"({ id }) { const c = s.steps.find((x) => x.id === id); c.beats++; if (c.status === "ended") c.status = "gone"; return c.status === "taken"; },
    "mates/macCalls:finish"({ id, ok, result }) { const c = s.steps.find((x) => x.id === id); if (c.status === "taken") { Object.assign(c, { status: "done", ok, result }); s.tell("mates/macCalls:waiting"); } },
  };
  const noSuch = (name) => new Error(`[CONVEX] Could not find public function for '${name}'`);
  const macCalls = {
    "mates/macItems:add"({ mateId, deviceId, deviceName, now, items }) {
      if (items.length > 100) throw new Error("At most 100 items at a time");
      if (!s.db["mates/index:list"].some((m) => m._id === mateId)) return { gone: true };
      const all = (s.macs[mateId] ??= []), off = Date.now() - now;
      for (const i of items) if (!all.some((x) => x.itemId === i.itemId)) all.push({ ...i, at: i.at + (Math.abs(off) > 30_000 ? off : 0), deviceId, deviceName, seq: all.length + 1 });
      s.tell("mates/macItems:list");
      return { ok: true };
    },
    "mates/macItems:list"({ mateId, before = Infinity, limit = 200 }) {
      const all = (s.macs[mateId] ?? []).filter((i) => i.at < before).toSorted((a, b) => a.at - b.at);
      return { items: all.slice(-limit).map(({ seq, known, ...i }) => i), more: all.length > limit };
    },
  };
  const rowsOf = (list) => { const by = Object.fromEntries(Object.entries(s.clientIds).map(([c, id]) => [id, c])); return list.map((m) => ({ ...m, keepsMacChat: true, ...(s.macShare === false ? {} : { keepsMacShare: true }), ...(by[m._id] ? { clientId: by[m._id] } : {}) })); };
  // ---- the person's lessons (lessons/lessons.ts and shared.ts): a Map by their keys, or null for a server that has none ----
  s.lessons = null;
  s.othersLessons = []; // shared by somebody else: { token, title, description, body }
  const listed = ({ body, ...l }) => l, lessonsTold = () => s.tell("lessons/lessons:list");
  let clock = 1000;
  /** Written on the server, by the web app or another Mac too. */
  s.saveLesson = ({ key, title, description = "", body }, token = s.lessons.get(key)?.token ?? null) => { const l = { key, title, description, body, token, updatedAt: ++clock }; s.lessons.set(key, l); lessonsTold(); return { updatedAt: l.updatedAt }; };
  s.removeLesson = (key) => { s.lessons.delete(key); lessonsTold(); return null; };
  /** `base`: when the text was written that this one was made from, or null for a new one. */
  const based = ({ key, base }) => { if (base !== undefined && (s.lessons.get(key)?.updatedAt ?? null) !== base) throw Object.assign(new Error("ConvexError"), { data: { code: "lesson_changed", message: "This lesson was changed somewhere else." } }); };
  const lessonCalls = {
    "lessons/lessons:list": () => [...s.lessons.values()].map(listed).sort((a, b) => b.updatedAt - a.updatedAt),
    "lessons/lessons:get": ({ key }) => s.lessons.get(key) ?? null,
    "lessons/lessons:save": (args) => { based(args); return s.saveLesson(args); },
    "lessons/lessons:remove": ({ key }) => s.removeLesson(key),
    "lessons/shared:share": (args) => { based(args); const token = s.lessons.get(args.key)?.token ?? `token-${++clock}-`.padEnd(43, "x"); return { token, ...s.saveLesson(args, token) }; },
    "lessons/shared:stop": ({ key }) => { const l = s.lessons.get(key); if (l) l.token = null; lessonsTold(); return null; },
  };
  const ofLessons = (name, args) => { if (!s.lessons) throw noSuch(name); return structuredClone(lessonCalls[name](args)); };

  // ---- mates shared by link (mates/links.ts): a Map by their ids, { prepared, shared: { token, text } }, or null for a server that has none ----
  s.mateLinks = null;
  s.mateFile = (id) => `---\nname: ${s.db["mates/index:list"].find((m) => m._id === id)?.name}\n---\n\nHelps.`;
  const linkOf = (id) => { if (!s.mateLinks.has(id)) s.mateLinks.set(id, {}); return s.mateLinks.get(id); };
  const linkCalls = {
    "mates/links:draft": ({ mateId }) => { const now = s.mateFile(mateId), { prepared, shared = null } = linkOf(mateId); return { text: prepared ?? now, prepared: prepared !== undefined, now, shared }; },
    "mates/links:prepare": ({ mateId, text }) => ({ text: (linkOf(mateId).prepared = text.replace(/[\w.]+@[\w.]+/g, "[email]")) }),
    "mates/links:publish": ({ mateId, text }) => { if (!text.startsWith("---")) throw Object.assign(new Error("ConvexError"), { data: "The file has no name at its top." }); const l = linkOf(mateId); delete l.prepared; l.shared = { token: l.shared?.token ?? `mate-${++clock}-`.padEnd(43, "x"), text }; return { token: l.shared.token }; },
    "mates/links:stop": ({ mateId }) => { delete linkOf(mateId).shared; return null; },
  };
  const ofLinks = (name, args) => { if (!s.mateLinks) throw noSuch(name); return structuredClone(linkCalls[name](args)); };

  async function change(name, args) {
    if (name in linkCalls) return ofLinks(name, args);
    if (name in lessonCalls) return ofLessons(name, args);
    if (name in hands) return hands[name](args);
    if (name in macCalls) { if (!s.macChat) throw noSuch(name); return macCalls[name](args); }
    const asked = name === "mates/index:create" && args.clientId;
    if (asked && !s.macChat) throw new Error("ArgumentValidationError: Object contains extra field `clientId` that is not in the validator.");
    if (asked && asked in s.clientIds) { if (s.clientIds[asked]) return s.clientIds[asked]; throw new Error("This mate was removed."); }
    const value = await s.does?.(name, args);
    if (asked && typeof value === "string") s.clientIds[asked] = value;
    if (name === "mates/index:remove") { delete s.macs[args.mateId]; for (const c of Object.keys(s.clientIds)) if (s.clientIds[c] === args.mateId) s.clientIds[c] = null; }
    return value;
  }
  /** Out of reach (false): requests fail, and what Convex is asked waits, as the real one lets it, until it is back (true). */
  let cut = null;
  s.reach = (on) => {
    s.down = !on;
    if (on) { const was = cut; cut = null; was?.go(); for (const sub of s.convex?.subs ?? []) if (sub.on) sub.send(); } else if (!cut) { cut = {}; cut.over = new Promise((go) => { cut.go = go; }); }
    s.convex?.up(on);
  };
  const online = async () => { while (cut) await cut.over; };
  const read = (name, args) => { if (name in linkCalls) return ofLinks(name, args); if (name in lessonCalls) return ofLessons(name, args); if (name in hands) { if (!s.hands) throw noSuch(name); return hands[name](args); } if (name === "mates/macItems:list") { if (!s.macChat) throw noSuch(name); return macCalls[name](args); } if (s.macChat && name === "mates/index:list" && Array.isArray(s.db[name])) return rowsOf(s.db[name]); if (!(name in s.db)) throw name.startsWith("mates/outsideSettings:") ? noSuch(name) : new Error(`no stand-in for ${name}`); const v = s.db[name]; return typeof v === "function" ? v(args) : v; };
  class ConvexClient {
    constructor(url) { this.url = url; this.subs = new Set(); this.states = new Set(); s.lines.push(this); s.convex = this; setTimeout(() => this.up(!s.down), 1); }
    /** Its token has run out. */
    refetch() { return this.token({ forceRefreshToken: true }); }
    setAuth(fetchToken, onChange) { this.token = fetchToken; this.auth = fetchToken({ forceRefreshToken: false }).then((t) => { this.jwt = t; onChange(Boolean(t)); return t; }); }
    up(is) { for (const cb of this.states) cb({ isWebSocketConnected: is }); }
    subscribeToConnectionState(cb) { this.states.add(cb); return () => this.states.delete(cb); }
    onUpdate(fn, args, cb, failed) {
      const sub = { name: getFunctionName(fn), args, on: false, send: () => { if (cut) return; let v; try { v = read(sub.name, args); } catch (e) { if (!/could not find public function/i.test(e.message)) throw e; return failed?.(e); } cb(v); } };
      this.subs.add(sub);
      void this.auth.then(async () => { await online(); if (!this.subs.has(sub)) return; sub.on = true; const no = s.refuse?.[sub.name]; if (no) failed(no); else sub.send(); });
      return () => this.subs.delete(sub);
    }
    /** What is under way when it is closed never settles, as with the real one. */
    async open(answer) { const [ok, value] = await answer.then((v) => [true, v], (e) => [false, e]); if (this.closed) await new Promise(() => {}); if (!ok) throw value; return value; }
    query(fn, args) { return this.open((async () => { await this.auth; await online(); return read(getFunctionName(fn), args); })()); }
    mutation(fn, args) { const name = getFunctionName(fn); s.calls.push({ name, args }); return this.open((async () => { await online(); return change(name, args); })()); }
    async action(fn, args) { return this.mutation(fn, args); }
    async close() { this.closed = true; this.subs.clear(); this.states.clear(); }
  }
  /** A list on the server changed. */
  s.set = (name, value) => { s.db[name] = value; s.tell(name); };
  s.tell = (name) => { for (const sub of s.convex?.subs ?? []) if (sub.name === name) sub.send(); };
  s.clients = { ...real, ConvexClient };
  s.called = (name) => s.calls.filter((c) => c.name === name).map((c) => c.args);
  return s;
}
