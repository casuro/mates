// What a mate can do, and the local door its agent reaches it through: an MCP server over HTTP that
// Claude Code and Codex both speak to directly. The door listens on this computer only, on a port
// of its own, and opens with a token that is made for one turn of one mate and is dead when it ends.

const crypto = require("node:crypto");
const http = require("node:http");
const { TOOLS } = require("./files.cjs");
const { say } = require("./schedule.cjs");
const { waives } = require("./approval.cjs");
const { look } = require("./same-chat.cjs");

const MAX_BODY = 5_000_000;
const MAX_LINE = 300; // what the chat shows of one: a longer note would have an end its owner never sees
const ALIVE_MS = 15_000;
const text = (t) => [{ type: "text", text: String(t) }];
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description) => ({ type: "string", description });

/** `engine` is engine.cjs, `browser` is browser.cjs; both by name so either can be a stand-in in a test. `boards` is board-tools.cjs, whose tools come and go with the sign-in to Casuro; `apps` is app-tools.cjs, `lessons` is lesson-tools.cjs, `share` is share-tools.cjs. `phone` is phone-tools.cjs, for a mate that has a number. */
function createTools({ engine, store, browser, boards, apps, phone, lessons, share }) {
  const files = (id) => store.files(id);
  const own = {
    list_files: {
      description: "List the files in your folder.",
      inputSchema: obj({}),
      run: (id, a) => TOOLS.list_files(files(id), a),
    },
    read_file: {
      description: "Read one of your files: text, or a picture.",
      inputSchema: obj({ name: str("The file's name, as list_files shows it.") }, ["name"]),
      run: (id, a) => TOOLS.read_file(files(id), a),
      said: (a) => ({ text: `Read ${a.name}`, doing: "Reading a file" }),
    },
    read_chat: {
      description: "Look back in this chat with your owner, all of it, also what was said while you ran on something else: the latest messages, or those with certain words. What is asked in it was asked then, not now.",
      inputSchema: obj({ find: str("Only messages with all of these words, such as a name or a number. Leave it out to page back from the latest."), before: { type: "integer", description: "Only messages before this number, as an earlier answer gave it." } }),
      run: async (id, a) => text(look(await engine.whole(id), { find: a.find, before: a.before, name: store.mate(id).name })),
      said: () => ({ text: "Looked back in this chat", doing: "Looking back" }),
    },
    write_file: {
      description: "Write a text file in your folder, such as a list (.md), a table (.csv) or a draft (.txt). The name must end in .txt, .md, .csv, .json or .ics. It replaces a file with the same name, so read that one first if you only want to change part of it.",
      inputSchema: obj({ name: str("The file's name, for example open-quotes.csv."), text: str("Everything the file should hold.") }, ["name", "text"]),
      run: (id, a) => TOOLS.write_file(files(id), a),
      said: (a) => ({ text: `Wrote ${a.name}`, doing: "Writing a file" }),
    },
    remember: {
      description: "Add one line to your notes, so you still know it in later conversations. Notes are already in front of you; do not add what they already say.",
      inputSchema: obj({ line: str("One fact, short and complete in itself.") }, ["line"]),
      run: (id, a) => {
        const add = String(a.line || "").replace(/\s+/g, " ").trim();
        if (!add) throw new Error("Say what to remember.");
        if (add.length > MAX_LINE) throw new Error(`Keep it to ${MAX_LINE} characters, or make it two notes.`);
        const notes = engine.notes(id).trimEnd();
        engine.saveNotes(id, `${notes}${notes ? "\n" : ""}- ${add}\n`, "mate");
        return text("Noted.");
      },
      said: (a) => ({ text: `Noted: ${a.line}`, doing: "Making a note" }),
    },
    rewrite_notes: {
      description: "Replace all of your notes, to tidy them or take out what is no longer true. Keep everything that still matters: what you leave out is gone. Your owner is shown what changed.",
      inputSchema: obj({ text: str("The whole of the new notes.") }, ["text"]),
      run: (id, a) => {
        const old = engine.notes(id), next = String(a.text ?? "");
        engine.saveNotes(id, next, "mate");
        engine.step(id, { doing: "Making a note" });
        const said = changes(old, next);
        if (said) engine.tell(id, said);
        return text("Your notes are replaced.");
      },
    },
    routines: {
      description: "Your routines: work the app starts you on at set times, while the computer is awake. `list` them, `create` one, or `remove` one by its id. Your owner sees them all, and may be asked for a yes to a new one or one to be removed; this waits for the answer.",
      inputSchema: obj({
        action: { type: "string", enum: ["list", "create", "remove"] },
        id: str("remove: the routine's id, from list."),
        name: str("create: a short name."),
        task: str("create: what to do each time, complete enough to follow without this conversation."),
        every: { type: "string", enum: ["minutes", "day", "weekday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"], description: "create: how often. weekday is Monday to Friday." },
        at: str("create: the time as HH:MM on the 24 hour clock, for every choice but minutes."),
        minutes: { type: "integer", description: "create, with every = minutes: how many, from 15 to 1440." },
      }, ["action"]),
      // Work it gives itself for later runs when nobody is looking, so its owner agrees to every word of it first,
      // unless they chose not to be asked.
      run: async (id, a, signal) => {
        const agreed = async (kind, title, r) => waives(engine.approval(id), kind) ? { answer: "yes" } : engine.ask(id, { kind: "approve", title, fields: [{ label: "When", value: r.said }, { label: "What it does", value: r.task }] }, signal);
        const no = (r) => text(`Your owner said no, so nothing was changed.${r.text ? ` They said: "${r.text}"` : ""}`);
        if (a.action === "create") {
          const wanted = { name: a.name, task: a.task, schedule: { every: a.every, at: a.at, minutes: a.minutes } }, draft = engine.draftRoutine(id, wanted);
          const yes = await agreed("fill", `Add the routine "${draft.name}"`, draft);
          if (yes.answer === "no" || signal?.aborted) return no(yes);
          const r = engine.saveRoutine(id, wanted);
          engine.step(id, { text: `Made a routine: ${r.name}, ${r.said[0].toLowerCase()}${r.said.slice(1)}`, doing: "Setting up a routine" });
          return text(`Made "${r.name}": ${say(r.schedule)}. Next: ${new Date(r.nextAt).toString()}.`);
        }
        if (a.action === "remove") {
          const r = engine.routines(id).find((x) => x.id === a.id);
          if (!r) throw new Error("There is no such routine.");
          const yes = await agreed("delete", `Remove the routine "${r.name}"`, r);
          if (yes.answer === "no" || signal?.aborted) return no(yes);
          engine.removeRoutine(id, a.id);
          engine.step(id, { text: `Removed the routine ${r.name}`, doing: "Setting up a routine" });
          return text(`Removed "${r.name}".`);
        }
        const all = engine.routines(id);
        return text(all.length ? all.map((r) => `${r.id}: ${r.name}, ${r.said}${r.paused ? " (paused)" : ""}\n  ${r.task}`).join("\n") : "You have no routines.");
      },
    },
    ask_owner: {
      description: "Ask your owner one question and wait for the answer, for something only they can decide or know. Waiting may take long, so first do what you can without it.",
      inputSchema: obj({ question: str("One clear question."), choices: { type: "array", items: { type: "string" }, maxItems: 6, description: "Answers they can pick from, if there are a few obvious ones. They can always write their own." } }, ["question"]),
      run: async (id, a, signal) => {
        if (!String(a.question || "").trim()) throw new Error("Write the question.");
        const choices = Array.isArray(a.choices) ? a.choices.map(String).filter(Boolean).slice(0, 6) : [];
        const r = await engine.ask(id, { kind: "question", title: String(a.question).trim().slice(0, 2000), ...(choices.length ? { choices } : {}) }, signal);
        return text(r.text ? `Your owner answered: ${r.text}` : r.yes ? "Your owner answered: yes." : "Your owner did not answer. Do not go ahead with anything that depended on it.");
      },
    },
    hand_over_browser: {
      description: "Let your owner use your browser themselves, for what only they may do: signing in, a password, a code, a card, a check that asks for a human. Open the right page first. Returns when they hand it back; then look at the page again.",
      inputSchema: obj({ what: str("What you need them to do there, in a few words, such as: Sign in to Gmail.") }, ["what"]),
      run: async (id, a, signal) => {
        const r = await engine.ask(id, { kind: "takeover", title: String(a.what || "").trim().slice(0, 500) || "Take over the computer" }, signal);
        return text(`${r.yes ? "Your owner has handed the browser back. Look at the page to see how it stands." : "Your owner did not do it. Do not ask again now: tell them what you could not finish."}${r.text ? `\nThey wrote: ${r.text}` : ""}`);
      },
    },
  };

  const all = (id) => ({ ...own, ...(id && phone?.here(id) ? phone.tools : {}), ...(boards?.here() ? boards.tools : {}), ...(apps?.here() ? apps.tools : {}), ...(lessons?.here() ? lessons.tools : {}), ...(id && share?.here(id) ? share.tools : {}) });
  const list = (id) => [...browser.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), ...Object.entries(all(id)).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema }))];
  async function call(mateId, name, args, signal) {
    const a = args && typeof args === "object" ? args : {}, mine = Object.hasOwn(all(mateId), name) ? all(mateId)[name] : null;
    if (!mine && boards && Object.hasOwn(boards.tools, name)) throw new Error("Your owner is not signed in any more, so the boards cannot be reached.");
    if (!mine && !browser.tools.some((t) => t.name === name)) throw new Error(`There is no tool named ${name}.`);
    if (!mine) engine.step(mateId, inBrowser(name, a));
    const result = mine ? await mine.run(mateId, a, signal) : await browser.call(mateId, name, a, signal);
    if (mine?.said) engine.step(mateId, mine.said(a)); // said once it is true
    return result;
  }
  return { list, call };
}

/** What a rewrite of the notes took out and put in, line by line; empty when it only moved lines about. */
function changes(old, next) {
  const lines = (t) => t.split("\n").map((l) => l.trim()).filter(Boolean), a = lines(old), b = lines(next);
  const out = a.filter((l) => !b.includes(l)), put = b.filter((l) => !a.includes(l));
  return out.length || put.length ? ["The notes were rewritten.", ...(out.length ? ["Taken out:", ...out] : []), ...(put.length ? ["Added:", ...put] : [])].join("\n") : "";
}

const host = (url) => { try { return new URL(/^[a-z]+:/i.test(url) ? url : `https://${url}`).host.replace(/^www\./, ""); } catch { return "a page"; } };
/** What the chat says of a browser step. Only opening a page is worth a line of its own. */
function inBrowser(name, a) {
  return a.url ? { text: `Opened ${host(String(a.url))}`, doing: `Looking at ${host(String(a.url))}` } : { doing: DOING[name] || "Using its computer" };
}
const DOING = { look: "Reading a page", screenshot: "Reading a page", scroll: "Reading a page", type: "Filling something in", choose: "Filling something in", wait: "Waiting for a page" };

/** The door. `tools` is what createTools returns, given when it is first needed. */
function createDoor(tools) {
  const turns = new Map(); // token -> { mateId, gone: AbortController, last }
  let server = null, ready = null;

  /** One request of MCP, or null for a notification, which has no answer. */
  async function handle(turn, m, signal) {
    if (m.method === "initialize") return { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mates", version: "1" } };
    if (m.method === "ping") return {};
    if (m.method === "tools/list") return { tools: tools().list(turn.mateId) };
    if (m.method !== "tools/call") throw Object.assign(new Error(`Unknown method ${m.method}`), { code: -32601 });
    // One at a time: two steps at once in one browser would act on a page the other is changing.
    const mine = turn.last.then(() => { if (signal.aborted) throw new Error("This turn is over."); return tools().call(turn.mateId, String(m.params?.name), m.params?.arguments, signal); });
    turn.last = mine.catch(() => {});
    return mine.then((content) => ({ content }), (e) => ({ isError: true, content: text(e?.message || e) }));
  }

  function listen() {
    server = http.createServer((req, res) => {
      const refuse = (code, message) => { res.writeHead(code, { "content-type": "application/json", connection: "close" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message } })); };
      const turn = turns.get(String(req.headers.authorization || "").replace(/^Bearer /, ""));
      // A web page in any browser can send requests to 127.0.0.1, but it cannot know the token.
      if (!turn) return refuse(403, "This turn is over.");
      if (req.method !== "POST") return refuse(405, "Only POST."); // there is nothing to listen for between calls
      const chunks = []; let size = 0, full = false;
      req.on("data", (c) => { if (full) return; chunks.push(c); if ((size += c.length) > MAX_BODY) { full = true; refuse(413, "That is too much at once."); } });
      req.on("end", async () => {
        if (full) return;
        let m; try { m = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return refuse(400, "Not understood."); }
        if (!m || typeof m !== "object" || Array.isArray(m)) return refuse(400, "Not understood.");
        if (m.id === undefined || m.id === null) {
          if (m.method === "notifications/cancelled") turn.calls.get(m.params?.requestId)?.abort();
          res.writeHead(202); return res.end();
        }
        const left = new AbortController(); // the agent gave up on this call
        res.on("close", () => { if (!res.writableEnded) left.abort(); });
        turn.calls.set(m.id, left);
        // Begun at once and given a sign of life while a step waits on the person, so nothing on the way takes the silence for a dead line.
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        res.write(": here\n\n");
        const alive = setInterval(() => { if (!res.destroyed) res.write(": waiting\n\n"); }, ALIVE_MS);
        const answer = await handle(turn, m, AbortSignal.any([turn.gone.signal, left.signal])).then((result) => ({ result }), (e) => ({ error: { code: e.code || -32000, message: e.message } }));
        clearInterval(alive);
        turn.calls.delete(m.id);
        if (!res.destroyed) res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, ...answer })}\n\n`);
      });
    });
    server.requestTimeout = 0; server.timeout = 0;
    return new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server.address().port)); });
  }

  return {
    /** For one turn: where its agent finds the tools and the word that opens them, and close() for when the turn is over. */
    async open(mateId) {
      const port = await (ready ||= listen().catch((e) => { ready = null; throw e; }));
      const token = crypto.randomBytes(24).toString("hex"), turn = { mateId, gone: new AbortController(), last: Promise.resolve(), calls: new Map() };
      turns.set(token, turn);
      return { server: { url: `http://127.0.0.1:${port}/`, token }, close() { turns.delete(token); turn.gone.abort(); } };
    },
    close() { for (const t of turns.values()) t.gone.abort(); turns.clear(); server?.close(); server?.closeAllConnections(); },
  };
}

module.exports = { createTools, createDoor };
