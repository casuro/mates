// The mates' own avatars on this Mac (docs/mates-desktop.md, "Own avatars"). Each has a folder, avatars/<id>/, with its pictures and avatar.json.
// One made here is drawn by the person's ChatGPT through Codex: four drafts, and from the picked one the laptop and the phone. One may be a picture the
// person chose, as it is. One made by Mates Cloud has the server's id, and here only copies: the window loads nothing from the web. What the window gets are addresses of the
// scheme below, which reaches these pictures and nothing else.
//
//   dir        the folder of them all
//   portraits  the folder of our own animals: one goes along to show the style
//   codex      { draws(signal), picture({ cwd, prompt, images, onLimits }, signal) }     agents/codex.cjs
//   ready      () => whether Codex is signed in, `full` () => whether its plan is known to be used up
//   normalize  (bytes) => the PNG that is kept                                            avatar-pictures.cjs
//   cloud      () => Mates Cloud's side, cloud/avatars.cjs, or undefined
//   used       () => the ids mates have, or null while that is not known for sure
//   on         { making(avatar), changed(), limits(said), spent() }; `making` is an `AvatarMaking` of src/types.ts
//
// No Electron in this file, so tests run it.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { newId, writeFile } = require("./store.cjs");
const { kindOf } = require("./avatar-pictures.cjs");
const style = require("./avatar-style.cjs");

const SCHEME = "mates-avatar";
const STATES = ["standing", "laptop", "phone"], MADE = ["laptop", "phone"]; // `MADE`: from the picked draft, which is "standing" itself
const ID = /^[\w-]{1,64}$/, FILE = /^[\w-]{1,64}\.(png|jpg|webp)$/, TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
const NOT_FINISHED = "It was not finished. Try again.", NOT_MADE = "The picture could not be made. Try again.", NOT_LOADED = "The picture could not be loaded.";
const MOST = 20_000_000; // bytes of a picture from the server
const OWN = 3 * 1024 * 1024; // of one the person chose, as much as the server takes
const GRACE = 5 * 60_000, SITTING = 30 * 60_000, LOOK = 60_000, KNOWN_FOR = 10 * 60_000, AGAIN = 60_000, SETTLE = 10_000;
const TRIES = [0, 2000, 10_000];
const gone = () => new Error("This avatar is not there any more.");

function createAvatars({ dir, portraits, codex, ready, full = () => false, normalize, cloud = () => undefined, used, fetch = globalThis.fetch, now = Date.now, on = {}, tries = TRIES }) {
  const records = new Map(); // id -> what its avatar.json holds
  const tasks = new Map(); // `${id}/drafts` or `${id}/${state}` -> the AbortController of what makes it
  const running = new Set(); // their promises
  const opened = new Map(); // id -> when the window last asked for something of it
  const worn = new Set(), shown = new Set(); // seen on a mate in this run; seen in a list of the server's that is no list of mates
  const follows = new Map(); // id of the server's -> stops hearing of it
  const unused = new Map(); // id -> since when no mate has it
  let timer = null, closed = false, plan = null;

  const at = (id, name = "") => { if (!ID.test(String(id))) throw gone(); return path.join(dir, id, name); };
  const save = (r) => writeFile(at(r.id, "avatar.json"), JSON.stringify(r, null, 2));
  const blank = (id, by, more) => ({ id, by, at: now(), words: "", references: [], drafts: [], master: null, status: "drafting", states: Object.fromEntries(STATES.map((s) => [s, { status: "making" }])), ...more });
  const known = (id) => { const r = records.get(id); if (!r) throw gone(); return r; };
  /** Whether it is still that one: it may have been dropped, or the app is closing. */
  const lives = (r) => !closed && records.get(r.id) === r;

  // ---- its files ----

  function keep(r, bytes, kind = kindOf(bytes)) {
    const name = `${newId()}.${kind}`;
    fs.mkdirSync(at(r.id), { recursive: true });
    fs.writeFileSync(at(r.id, name), bytes, { mode: 0o600 });
    return name;
  }
  /** Takes away the pictures nothing names any more. */
  function tidy(r) {
    const named = new Set(["avatar.json", ...r.references, ...r.drafts, r.master, ...STATES.map((s) => r.states[s].file), ...Object.values(r.copies ?? {})]);
    for (const f of fs.readdirSync(at(r.id))) if (!named.has(f)) fs.rmSync(at(r.id, f), { recursive: true, force: true });
  }
  const url = (id, file) => (file ? `${SCHEME}://pictures/${id}/${file}` : undefined);

  function shape(r) {
    return {
      avatarId: r.id, status: r.status, ...(r.error ? { error: r.error } : {}), drafts: r.drafts.map((f) => url(r.id, f) ?? null),
      states: Object.fromEntries(STATES.map((s) => { const { status, file, error } = r.states[s]; return [s, { status, ...(file ? { url: url(r.id, file) } : {}), ...(error ? { error } : {}) }]; })),
    };
  }
  function tell(r) {
    save(r);
    tidy(r);
    if (opened.has(r.id)) on.making?.(shape(r));
    on.changed?.();
  }

  // ---- made by ChatGPT ----

  const stop = (id, what) => { for (const [key, task] of tasks) if (key === `${id}/${what}` || (!what && key.startsWith(`${id}/`))) { task.abort(new Error("Stopped.")); tasks.delete(key); } };
  /** `act(signal)` makes one thing of this avatar in the place of whatever made it before. */
  function task(r, what, act) {
    stop(r.id, what);
    const key = `${r.id}/${what}`, mine = new AbortController();
    tasks.set(key, mine);
    const run = (async () => { try { await act(mine.signal); } catch (e) { console.error(`[mates] an avatar: ${e.message}`); } finally { if (tasks.get(key) === mine) tasks.delete(key); } })();
    running.add(run);
    void run.finally(() => { running.delete(run); on.changed?.(); });
  }
  /** One picture, checked and kept; `put(name)` notes it before anything else runs, or `tidy` for another would take it away. Each has an empty folder of its own to run in, which nothing is ever in. */
  async function draw(r, prompt, images, signal, put) {
    fs.mkdirSync(dir, { recursive: true });
    const cwd = fs.mkdtempSync(path.join(dir, ".work-"));
    try {
      const bytes = await codex.picture({ cwd, prompt, images, onLimits: (said) => on.limits?.(said) }, signal);
      signal.throwIfAborted();
      if (!lives(r)) throw new Error("Stopped.");
      put(keep(r, normalize(bytes), "png"));
    } finally { fs.rmSync(cwd, { recursive: true, force: true }); on.spent?.(); }
  }
  const portrait = (state) => path.join(portraits, state === "standing" ? "red-panda.png" : `red-panda-${state}.webp`);

  function drafts(r) {
    task(r, "drafts", async (signal) => {
      const images = [portrait("standing"), ...r.references.map((f) => at(r.id, f))], errors = [];
      await Promise.all(Array.from({ length: style.AVATAR_DRAFTS }, async (_, i) => {
        try {
          await draw(r, style.draftPrompt(r.words, r.references.length), images, signal, (file) => { r.drafts[i] = file; });
          tell(r);
        } catch (e) { if (!signal.aborted) errors.push(e.message || NOT_MADE); }
      }));
      if (signal.aborted || !lives(r)) return;
      const some = r.drafts.some(Boolean);
      Object.assign(r, { status: some ? "drafted" : "failed", error: some ? undefined : errors[0] ?? NOT_MADE });
      tell(r);
    });
  }
  /** `status` once nothing of it is being made. */
  const settled = (r) => { r.status = STATES.some((s) => r.states[s].status === "making") ? "making" : "ready"; };
  /** Always from the picked draft, never from another state, so that they do not drift apart. One it had stays until the new one is there. */
  function make(r, state) {
    r.states[state] = { status: "making", ...(r.states[state].file ? { file: r.states[state].file } : {}) };
    settled(r);
    task(r, state, async (signal) => {
      const { master } = r, was = r.states[state];
      let next;
      try {
        await draw(r, state === "standing" ? style.masterPrompt() : style.statePrompt(state), [at(r.id, master), ...(state === "standing" ? [] : [portrait(state)])], signal, (file) => { if (r.states[state] === was) r.states[state] = next = { status: "ready", file }; });
      } catch (e) { next = { status: "failed", error: e.message || NOT_MADE, ...(was.file ? { file: was.file } : {}) }; }
      if (!next || signal.aborted || !lives(r) || ![was, next].includes(r.states[state])) return;
      r.states[state] = next;
      settled(r);
      tell(r);
      void upload(r);
    });
  }

  // ---- what the window asks ----

  function asked({ words, references = [] } = {}) {
    words = String(words ?? "").trim();
    if (words.length > style.AVATAR_WORDS_MAX) throw new Error(`Use at most ${style.AVATAR_WORDS_MAX} characters.`);
    if (!Array.isArray(references) || references.length > style.AVATAR_REFERENCES_MAX) throw new Error(`Add at most ${style.AVATAR_REFERENCES_MAX} pictures.`);
    if (!words && !references.length) throw new Error("Say what it looks like, or add a picture.");
    return { words, references: references.map(({ bytes } = {}) => {
      const data = ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null, kind = data && kindOf(data);
      if (!kind) throw new Error("Add a PNG, JPEG or WebP picture.");
      if (data.length > style.AVATAR_REFERENCE_BYTES) throw new Error("A picture can be 10 MB at most.");
      return { bytes: data, type: TYPES[kind], kind };
    }) };
  }
  const there = () => { const c = cloud(); if (!c?.ready()) throw new Error("Sign in to Mates Cloud first."); return c; };

  /** Whether the plan makes pictures: ChatGPT's free one does not. Asked again now and then, since a plan changes. */
  async function draws() {
    if (!ready()) return false;
    if (!plan || now() - plan.at > KNOWN_FOR) {
      const mine = plan = { at: now(), is: codex.draws(AbortSignal.timeout(15_000)).catch((e) => { console.error(`[mates] whether ChatGPT makes pictures is not known: ${e.message}`); if (plan === mine) plan = null; return false; }) };
    }
    return await plan.is;
  }
  /** The person's own plan first: it costs them no credits. One that is used up is still named where there is no other, and says so when it is asked. */
  async function makers() {
    const inCloud = Boolean(cloud()?.ready()), here = await draws();
    return [...(here && !(inCloud && full()) ? ["chatgpt"] : []), ...(inCloud ? ["cloud"] : [])];
  }

  async function start({ by, ...ask } = {}) {
    const { words, references } = asked(ask);
    if (by === "cloud") {
      const id = await there().start({ words, references });
      records.set(id, blank(id, "cloud", { org: there().org(), words }));
      opened.set(id, now());
      save(records.get(id));
      follow(id);
      return id;
    }
    if (by !== "chatgpt") throw new Error("Choose what makes it first.");
    if (!(await draws())) throw new Error("Your ChatGPT plan cannot make pictures here.");
    const r = blank(`mac-${newId()}`, "chatgpt", { words, drafts: Array(style.AVATAR_DRAFTS).fill(null) });
    r.references = references.map((p) => keep(r, p.bytes, p.kind));
    records.set(r.id, r);
    opened.set(r.id, now());
    save(r);
    drafts(r);
    setImmediate(() => { if (lives(r)) on.making?.(shape(r)); }); // the window has its id by then
    return r.id;
  }
  /** Pictures of the person's own, as the window squared them. A state without one is the first there is, and nothing is made. */
  function own(given) {
    const pictures = STATES.flatMap((s) => {
      const bytes = given?.[s];
      if (bytes === undefined) return [];
      const data = ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
      if (!data || kindOf(data) !== "png" || data.length > OWN) throw new Error("This picture could not be read.");
      return [[s, data]];
    });
    if (!pictures.length) throw new Error("Choose a picture first.");
    const r = blank(`mac-${newId()}`, "own", { status: "ready" }), files = Object.fromEntries(pictures.map(([s, data]) => [s, keep(r, data, "png")])), first = files[pictures[0][0]];
    Object.assign(r, { master: files.standing ?? first, states: Object.fromEntries(STATES.map((s) => [s, { status: "ready", file: files[s] ?? first }])) });
    records.set(r.id, r);
    opened.set(r.id, now());
    save(r);
    return { id: r.id, ...Object.fromEntries(STATES.map((s) => [s, url(r.id, r.states[s].file)])) };
  }
  async function redraft(id, ask) {
    const r = known(id), { words, references } = asked(ask);
    opened.set(id, now());
    if (r.by === "cloud") { await there().redraft(id, { words, references }); return follow(id); }
    if (!(await draws())) throw new Error("Your ChatGPT plan cannot make pictures here.");
    stop(id);
    for (const s of STATES) if (r.states[s].status === "making" && r.master) r.states[s] = { ...r.states[s], status: "failed", error: NOT_FINISHED };
    Object.assign(r, { words, references: references.map((p) => keep(r, p.bytes, p.kind)), drafts: Array(style.AVATAR_DRAFTS).fill(null), status: "drafting", error: undefined });
    tell(r);
    drafts(r);
  }
  async function choose(id, pick) {
    const r = known(id);
    opened.set(id, now());
    if (r.by === "cloud") { await there().choose(id, pick); return follow(id); }
    const file = r.drafts[pick];
    if (!file) throw new Error("Choose one of the drafts first.");
    if (r.master === file && r.status !== "drafted") return;
    stop(id); // drafts still on their way are not needed
    Object.assign(r, { master: file, error: undefined, states: { ...blank(id).states, standing: { status: "ready", file } } });
    for (const s of MADE) make(r, s);
    tell(r);
  }
  async function again(id, state) {
    const r = known(id);
    if (!STATES.includes(state)) throw new Error("There is no such picture.");
    opened.set(id, now());
    if (r.by === "cloud") { await there().again(id, state); return follow(id); }
    if (!r.master) throw new Error("Choose one of the drafts first.");
    if (r.states[state].status === "making" && tasks.has(`${id}/${state}`)) return;
    if (!(await draws())) throw new Error("Your ChatGPT plan cannot make pictures here.");
    make(r, state);
    tell(r);
  }
  function forget(id) {
    stop(id);
    follows.get(id)?.(); follows.delete(id);
    for (const set of [records, opened, unused, worn, shown]) set.delete(id);
    fs.rmSync(at(id), { recursive: true, force: true });
  }
  /** One a mate has is only no longer being chosen for: it stays. */
  async function drop(id) {
    if (!records.has(id)) return;
    const { by } = known(id), has = used();
    if (!has || has.has(id)) { opened.delete(id); return; }
    forget(id);
    if (by === "cloud" && cloud()?.ready()) await cloud().drop(id).catch(() => {}); // the server takes away by itself what nobody has
  }

  // ---- made by Mates Cloud: copies ----

  const later = new Map(); // id -> not tried again before
  const loads = new Map(); // `${id} ${url}` -> the loading under way
  /** The name of the copy of a picture of the server's, or null and it is fetched. `then` is called when it is there, or cannot be had. */
  function copy(r, from, then) {
    r.copies ??= {};
    const name = crypto.createHash("sha256").update(String(from)).digest("hex").slice(0, 24), had = r.copies[name];
    if (had) return had;
    const key = `${r.id} ${name}`;
    if (loads.has(key)) return null;
    loads.set(key, (async () => {
      for (const wait of tries) {
        if (wait) await new Promise((yes) => setTimeout(yes, wait).unref?.());
        try {
          const to = new URL(from);
          if (to.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(to.hostname)) return;
          const res = await fetch(to.href, { signal: AbortSignal.timeout(30_000) });
          if (!res.ok || Number(res.headers.get("content-length")) > MOST) continue;
          const bytes = Buffer.from(await res.arrayBuffer()), kind = bytes.length <= MOST && kindOf(bytes);
          if (!kind || !lives(r)) return;
          r.copies[name] = keep(r, bytes, kind);
          return;
        } catch { /* once more */ }
      }
    })().finally(() => { loads.delete(key); if (lives(r)) then(Boolean(r.copies[name])); }));
    return null;
  }
  /** Of the copies, only those the server still names. */
  function only(r, urls) {
    const names = new Set(urls.filter(Boolean).map((u) => crypto.createHash("sha256").update(String(u)).digest("hex").slice(0, 24)));
    r.copies = Object.fromEntries(Object.entries(r.copies ?? {}).filter(([name]) => names.has(name)));
  }
  /** Hears of one of the server's while it is made. */
  function follow(id) {
    if (follows.has(id)) return;
    let last = null;
    const bad = new Set(); // addresses that could not be had, until the server tells of it again
    const take = (value) => {
      const r = records.get(id);
      if (!value || !r) return;
      last = value;
      const get = (from) => (from && !bad.has(from) ? copy(r, from, (ok) => { if (!ok) bad.add(from); take(last); }) : null);
      const draftsNow = (value.drafts ?? []).map(get), states = {};
      // Not "drafted" before the window has one to show.
      const none = value.status === "drafted" && !draftsNow.some(Boolean), waits = none && (value.drafts ?? []).some((from) => from && !bad.has(from));
      for (const s of STATES) {
        const { status, url: from, error } = value.states?.[s] ?? { status: "making" }, file = get(from) ?? r.states[s].file;
        const lacks = status === "ready" && !(from && r.copies?.[crypto.createHash("sha256").update(String(from)).digest("hex").slice(0, 24)]);
        const failed = bad.has(from);
        states[s] = { status: lacks ? (failed ? "failed" : "making") : status, ...(file ? { file } : {}), ...(error || (lacks && failed) ? { error: error ?? NOT_LOADED } : {}) };
      }
      Object.assign(r, { status: waits ? "drafting" : none ? "failed" : value.status, error: none && !waits ? value.error ?? NOT_LOADED : value.error, drafts: draftsNow, states });
      if (![...loads.keys()].some((k) => k.startsWith(`${id} `))) only(r, [...(value.drafts ?? []), ...STATES.map((s) => value.states?.[s]?.url)]);
      tell(r);
    };
    try { follows.set(id, there().follow(id, (value) => { bad.clear(); take(value); })); } catch (e) { console.error(`[mates] an avatar could not be followed: ${e.message}`); }
  }
  /**
   * The id here of the avatar a row of the server's has ({ avatarId, standing, laptop, phone }, addresses), and its pictures are fetched. One that was made
   * here keeps its own id for as long as the server's is a copy of it. `listed`: it is seen in a list, on whoever's mate. undefined: the server knows no avatars.
   */
  function fromCloud(avatar, listed = false) {
    if (!avatar) return avatar;
    const { avatarId } = avatar;
    if (!ID.test(String(avatarId))) return null;
    if (listed) shown.add(avatarId);
    const urls = STATES.map((s) => avatar[s]).join(" ");
    for (const r of records.values()) for (const copyThere of Object.values(r.cloud ?? {})) if (copyThere.id === avatarId) {
      if (!copyThere.urls || now() - copyThere.sent < SETTLE) copyThere.urls = urls;
      if (copyThere.urls === urls) { unused.delete(r.id); return r.id; } // else it was changed elsewhere since
    }
    let r = records.get(avatarId);
    if (!r) { r = blank(avatarId, "cloud", { status: "ready" }); records.set(avatarId, r); }
    if (r.urls === urls || follows.has(avatarId) || !cloud()?.reached() || later.get(avatarId) > now()) return avatarId;
    r.urls = urls;
    const take = (ok) => {
      if (ok === false) later.set(avatarId, now() + AGAIN);
      const files = STATES.map((s) => (avatar[s] ? copy(r, avatar[s], take) : null));
      if (r.urls !== urls) return;
      if (!files[0]) { if (ok === false) r.urls = null; return; } // asked for again with the next list
      STATES.forEach((s, i) => { if (files[i]) r.states[s] = { status: "ready", file: files[i] }; else if (ok === false) r.urls = null; });
      if (files.every((f, i) => f || !avatar[STATES[i]])) only(r, STATES.map((s) => avatar[s]));
      tell(r);
    };
    take();
    return avatarId;
  }

  // ---- made here, and used by a mate of the cloud ----

  const sending = new Map(); // id -> the sending under way
  /** One at a time for each. What has a file there already is not sent again. */
  function send(r, adopt) {
    const go = (sending.get(r.id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const c = there(), org = c.org(), file = (s) => r.states[s].file;
      let had = r.cloud?.[org];
      if (had && !(await c.has(had.id))) { delete r.cloud[org]; had = undefined; save(r); }
      if (!file("standing")) throw new Error("Choose one of the drafts first.");
      if (!had) {
        if (!adopt) return null;
        const has = Object.fromEntries(STATES.flatMap((s) => (file(s) ? [[s, file(s)]] : []))), given = {}, sent = {};
        for (const [s, f] of Object.entries(has)) given[s] = sent[f] ??= await c.upload(fs.readFileSync(at(r.id, f)));
        const id = await c.adopt({ words: r.words, ...given });
        r.cloud = { ...r.cloud, [org]: { id, has, urls: null, sent: now() } };
        save(r);
        return id;
      }
      for (const s of STATES) if (file(s) && file(s) !== had.has[s]) {
        const f = file(s);
        await c.fill({ avatarId: had.id, state: s, storageId: await c.upload(fs.readFileSync(at(r.id, f))) });
        had.has[s] = f;
        Object.assign(had, { urls: null, sent: now() });
        save(r);
      }
      return had.id;
    });
    sending.set(r.id, go);
    const over = () => { if (sending.get(r.id) === go) sending.delete(r.id); };
    go.then(over, over);
    return go;
  }
  /** What was made here since goes to the server's copy; while that is out of reach, with a later look. */
  async function upload(r) {
    const c = cloud(), had = c?.ready() && r.cloud?.[c.org()];
    if (!had || sending.has(r.id) || later.get(r.id) > now() || !STATES.some((s) => r.states[s].file && r.states[s].file !== had.has[s])) return;
    try { await send(r); later.delete(r.id); } catch (e) { later.set(r.id, now() + AGAIN); console.error(`[mates] an avatar could not be copied to Mates yet: ${e.message}`); }
  }
  /** The server's id for an avatar, which is sent there first where it was made here. undefined: it is not there any more, and nothing is changed. */
  async function toCloud(id) {
    if (!id) return null;
    const r = records.get(id);
    if (!r) return id.startsWith("mac-") ? undefined : id;
    if (r.by === "cloud" && !r.cloud?.[there().org()] && (await there().has(id) || !r.states.standing.file)) return id;
    return await send(r, true); // its own copy there is gone, or it is another organization's
  }

  // ---- what no mate has goes ----

  function sweep() {
    for (const r of records.values()) void upload(r);
    const has = used();
    if (!has) return;
    for (const [id, r] of records) {
      const mine = has.has(id), busy = sending.has(id) || [...tasks.keys()].some((k) => k.startsWith(`${id}/`));
      if (mine) worn.add(id);
      if (mine && !busy && !(now() - opened.get(id) < SITTING)) {
        opened.delete(id);
        follows.get(id)?.(); follows.delete(id);
        if (r.drafts.length || r.references.length) { Object.assign(r, { drafts: [], references: [], ...(r.status === "failed" || r.status === "drafted" ? { status: "ready", error: undefined } : {}) }); save(r); tidy(r); } // it was chosen
      }
      const keeps = mine || busy || (opened.has(id) && !worn.has(id)) || shown.has(id) || (r.by === "cloud" && !cloud()?.reached()); // out of reach, it could not be had again
      if (keeps) unused.delete(id);
      else if (!unused.has(id)) unused.set(id, now());
      else if (now() - unused.get(id) >= GRACE) forget(id);
    }
  }

  /** What was being made when the app was closed was not finished, and can be made again. */
  function open() {
    let names = []; try { names = fs.readdirSync(dir); } catch { return; }
    for (const id of names) {
      if (id.startsWith(".work-") || !ID.test(id)) { fs.rmSync(path.join(dir, id), { recursive: true, force: true }); continue; }
      let r; try { r = JSON.parse(fs.readFileSync(at(id, "avatar.json"), "utf8")); } catch { r = null; }
      if (r?.id !== id || !STATES.every((s) => r.states?.[s]) || ![r.drafts, r.references].every(Array.isArray)) { fs.rmSync(at(id), { recursive: true, force: true }); continue; } // its mate shows its animal
      const is = (f) => Boolean(f) && FILE.test(f) && fs.existsSync(at(id, f));
      r.drafts = r.drafts.map((f) => (is(f) ? f : null));
      for (const s of STATES) {
        const { status, file, error } = r.states[s], got = is(file);
        r.states[s] = { status: status === "making" || !got ? "failed" : status, ...(got ? { file } : {}), ...(status === "making" || !got ? { error: error ?? NOT_FINISHED } : error ? { error } : {}) };
      }
      if (r.copies) r.copies = Object.fromEntries(Object.entries(r.copies).filter(([, f]) => is(f)));
      if (r.urls && !STATES.every((s) => r.states[s].file)) r.urls = null;
      if (r.status === "drafting") { const some = r.drafts.some(Boolean); r.status = some ? "drafted" : "failed"; if (!some) r.error = NOT_FINISHED; }
      if (r.status === "making") r.status = "ready";
      records.set(id, r);
      save(r);
      tidy(r);
    }
  }
  open();

  return {
    makers, start, own, redraft, choose, again, drop, fromCloud, toCloud, sweep,
    /** What the window draws for an id: `MateAvatar` of src/types.ts, or null, and the mate shows its animal. */
    of(id) {
      const r = records.get(id), standing = r?.states.standing.file;
      return standing ? { id, ...Object.fromEntries(STATES.map((s) => [s, url(id, r.states[s].file ?? standing)])) } : null;
    },
    working: () => tasks.size > 0,
    /** Begins to look after the folder, every minute. */
    watch() { timer = setInterval(sweep, LOOK); timer.unref?.(); },
    /** Answers the scheme: a picture of an avatar, by its exact name, and nothing else. */
    async serve(address) {
      const no = new Response(null, { status: 404 });
      let u; try { u = new URL(address); } catch { return no; }
      const [, id, file, more] = u.pathname.split("/");
      if (u.protocol !== `${SCHEME}:` || u.host !== "pictures" || more !== undefined || !ID.test(id ?? "") || !FILE.test(file ?? "")) return no;
      const where = at(id, file);
      try {
        if (!fs.lstatSync(where).isFile() || !fs.lstatSync(at(id)).isDirectory()) return no;
        return new Response(fs.readFileSync(where), { headers: { "content-type": TYPES[file.split(".").pop()], "x-content-type-options": "nosniff", "cache-control": "max-age=31536000, immutable" } });
      } catch { return no; }
    },
    /** The app is quitting: whatever is being made is stopped. It is told as not finished at the next start. */
    async close() {
      closed = true;
      clearInterval(timer);
      for (const t of tasks.values()) t.abort(new Error("Stopped."));
      for (const end of follows.values()) end();
      await Promise.all([...running]);
    },
  };
}

module.exports = { createAvatars, SCHEME };
