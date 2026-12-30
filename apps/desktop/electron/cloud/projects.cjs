// Projects and their boards (apps/web/convex/mates/projects.ts and board.ts), in the shapes of src/projects/board.ts.
// The server says who sees and may do what, and moves the cards agents work on; this file only follows and asks.

const CAN_NOT = "That could not be saved. Try again.";
/** A server from before there were projects says so in these words. */
const unknown = (e) => /could not find public function/i.test(String(e?.message || e));

const { createGiven } = require("./given.cjs");

/**
 *   api, watch, line, faceOf, avatarOf, pictures   as in index.cjs
 *   mutate, ask    as in index.cjs
 *   feed, unfeed   one thing followed under a key, and let go
 *   home           () => the open organization, or null;  over: () => whether it is only to be looked at
 *   kept           () => what was last seen: `projects`, the server's list. null: there are none here
 *   read, write    (projectId, cards) the cards last seen of a board
 *   on             { state(), board(projectId, cards) }
 */
function createProjects({ api, watch, ask, mutate, feed, unfeed, line, faceOf, avatarOf = () => null, pictures, home, over, kept, save, read, write, appUrl, notify = () => {}, on }) {
  const given = createGiven({ notify, line, seen: { read: (id) => kept().given?.[id], write(id, at) { kept().given = { ...kept().given, [id]: at }; save(); } } });
  let settleNow = () => {};
  const open = new Map(); // project id -> its cards, as the server has them
  const job = { wanted: () => [], heard() {}, following: null }; // boards with work a mate on this Mac gave away (../jobs.cjs); `following`: project id -> its end, while there is a connection
  function sync() {
    if (!job.following) return;
    const want = new Set(job.wanted());
    for (const [id, stop] of job.following) if (!want.has(id)) { stop(); job.following.delete(id); }
    for (const projectId of want) if (!job.following.has(projectId)) {
      const own = [];
      job.following.set(projectId, () => { for (const stop of own) stop(); });
      watch(own, api().mates.board.list, { projectId }, (value) => job.heard(projectId, value?.cards || []));
    }
  }

  /** People's pictures as text, since the window loads nothing from the web; mates by their character, or their own avatar. */
  function who(w) {
    if (!w) return undefined;
    const { imageUrl, avatar, ...rest } = w, picture = pictures.now(imageUrl);
    return { ...rest, ...(picture ? { imageUrl: picture } : {}), ...(w.kind === "mate" ? { character: faceOf({ _id: w.id, shape: w.character }), avatar: avatarOf(avatar) } : {}) };
  }
  const project = (p) => ({ ...p, createdBy: who(p.createdBy) });
  function card(c) {
    const { assignee, work, ...rest } = c, chat = work?.chat;
    return {
      ...rest, creator: who(c.creator), ...(assignee ? { assignee: who(assignee) } : {}),
      // A channel is only on the web.
      ...(work ? { work: { ...work, ...(chat ? { chat: { ...chat, ...(chat.channelId ? { url: `${appUrl()}/mates/channels/${chat.channelId}` } : {}) } } : {}) } } : {}),
    };
  }
  const draw = (id) => (open.get(id) || []).map(card);
  const key = (id) => `board:${id}`;
  const giving = (a) => (a ? { kind: a.kind, id: a.id } : a);
  /** Only what is named, so that nothing else is changed. */
  const named = (from, names) => Object.fromEntries(names.filter((n) => from?.[n] !== undefined).map((n) => [n, n === "assignee" ? giving(from[n]) : from[n]]));

  return {
    /** Follows the list of the organization, with everything else of it. */
    enter(list, organizationId) {
      const take = (projects) => { kept().projects = projects; save(); on.state(); };
      const mine = job.following = new Map();
      list.push(() => { settleNow = () => {}; for (const stop of mine.values()) stop(); mine.clear(); if (job.following === mine) job.following = null; });
      sync();
      // The one every organization has is made when somebody first comes who needs it. A server from before there was one says nothing of it on its rows.
      let making = false, heard = false;
      const settle = (projects) => {
        if (making || over() || projects.some((p) => p.isDefault !== false)) return;
        making = true;
        mutate(api().mates.board.ensureDefault, { organizationId }, CAN_NOT).catch(() => { making = false; }); // asked again when the list next changes, or with the next connection
      };
      settleNow = () => { if (heard) settle(kept().projects || []); };
      watch(list, api().mates.projects.list, { organizationId }, (value) => { const projects = value?.projects || []; heard = true; take(projects); settle(projects); }, (e) => { if (unknown(e)) take(null); });
      watch(list, api().mates.board.givenToMe, { organizationId }, (value) => given(organizationId, value?.cards || []), () => {}); // a server from before it has nothing to tell
    },
    /** The server can be asked: the list may have come a moment before. */
    connected: () => settleNow(),
    /** null: there are no projects here. */
    rows: () => kept().projects?.map(project) ?? null,
    /** A picture has come. */
    redraw() { for (const id of open.keys()) on.board(id, draw(id)); if (kept().projects) on.state(); },
    forget() { open.clear(); },

    calls: {
      async create({ name, visibility } = {}) {
        if (!home()) throw new Error("Your account has no organization to make a project in.");
        return await mutate(api().mates.projects.create, { organizationId: home(), name: line(name, 80), ...(visibility ? { visibility } : {}) }, "The project could not be made. Try again.");
      },
      async rename(projectId, name) { await mutate(api().mates.projects.rename, { projectId, name: line(name, 80) }, CAN_NOT); },
      async archive(projectId) { await mutate(api().mates.projects.archive, { projectId, archived: true }, "The project could not be archived. Try again."); },
      async people() {
        const all = await ask("query", api().mates.board.people, { organizationId: home() }, "The people could not be read. Try again.");
        await pictures.ready(all.users.map((u) => u.imageUrl));
        // Only an owner may start a mate or an agent: the list of mates has this person's alone, and so have the outside agents.
        const mates = new Set(kept().mates.map((m) => m._id)), own = [...(all.mates || []).filter((m) => mates.has(m.id)), ...(all.outside || [])].map((w) => w.id);
        return { ...Object.fromEntries(["users", "mates", "outside"].map((k) => [k, (all[k] || []).map(who)])), own };
      },
      /** The cards, followed from then on until `leave`. */
      async board(projectId) {
        const seen = () => { const cards = read(projectId); if (cards) open.set(projectId, cards); return Boolean(cards); };
        if (over()) { if (!open.has(projectId) && !seen()) throw new Error("Sign in to Mates Cloud first."); return draw(projectId); }
        const answer = feed(key(projectId), [[api().mates.board.list, { projectId }]], (value) => { open.set(projectId, value?.cards || []); return true; }, () => { write(projectId, open.get(projectId)); on.board(projectId, draw(projectId)); });
        // As last seen, while the server is asked.
        if (answer !== true && (open.has(projectId) || seen())) answer.catch(() => {}); else await answer;
        return draw(projectId);
      },
      async leave(projectId) { unfeed(key(projectId)); open.delete(projectId); },
      async addCard(card = {}) {
        return await mutate(api().mates.board.create, { ...named(card, ["projectId", "notes", "column", "assignee"]), title: line(card.title, 200) }, "The card could not be made. Try again.");
      },
      async changeCard(cardId, patch) { await mutate(api().mates.board.update, { cardId, ...named(patch, ["title", "notes", "assignee", "projectId"]) }, patch?.projectId ? "Could not move the card" : CAN_NOT); },
      async moveCard(cardId, to) { await mutate(api().mates.board.move, { cardId, ...named(to, ["column", "beforeId", "afterId"]) }, "The card could not be moved. Try again."); },
      async startCard(cardId) {
        // One a mate wants to send waits for this person's yes.
        const approvalId = [...open.values()].flat().find((c) => c._id === cardId)?.work?.approvalId;
        if (approvalId) return void (await mutate(api().mates.approvals.decide, { approvalId, decision: "approved" }, "This could not be sent. Try again."));
        await mutate(api().mates.board.start, { cardId }, "This could not be started. Try again.");
      },
      async removeCard(cardId) { await mutate(api().mates.board.remove, { cardId }, "The card could not be removed. Try again."); },

      /** For the mates of this Mac (../board-tools.cjs, ../jobs.cjs), and not for the window: as the server has it, asked anew. */
      agent: {
        here: () => Boolean(home() && !over() && kept().projects),
        home,
        list: () => kept().projects || [],
        projects: async (organizationId) => (await ask("query", api().mates.projects.list, { organizationId }, "The projects could not be read."))?.projects || [],
        /** The id of the organization's default project, made when there is none. */
        ensureDefault: () => mutate(api().mates.board.ensureDefault, { organizationId: home() }, "The default project could not be made."),
        cards: async (projectId) => (await ask("query", api().mates.board.list, { projectId }, "The board could not be read."))?.cards || [],
        people: () => ask("query", api().mates.board.people, { organizationId: home() }, "The people could not be read."),
        add: (card) => mutate(api().mates.board.create, named(card, ["projectId", "title", "notes", "assignee"]), "The card could not be made."),
        change: (cardId, patch) => mutate(api().mates.board.update, { cardId, ...named(patch, ["notes", "assignee"]) }, "The card could not be changed."),
        move: (cardId, to) => mutate(api().mates.board.move, { cardId, ...to }, "The card could not be moved."),
        /** `words`: all of what is sent, as its owner said yes to it. `quiet`: no mate of the cloud hears of it. A server that does not know that refuses the call. */
        start: (cardId, words) => mutate(api().mates.board.start, { cardId, quiet: true, words }, "The job could not be started."),
        /** From now on this outside agent of theirs is sent tasks without asking. */
        always: (agentId) => mutate(api().mates.outsideSettings.setAutoSend, { agentId, on: true }, "This could not be saved."),
        /** Boards followed whatever the window shows: `wanted()` gives their ids, looked at again at each `sync`. */
        follow(wanted, heard) { Object.assign(job, { wanted, heard }); sync(); },
        sync,
      },
    },
  };
}

module.exports = { unknown, createProjects };
