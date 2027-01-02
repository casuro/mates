// Which home answers the window. A mate lives on this Mac (engine.cjs) or in Mates Cloud (cloud/), and
// the window does not mind: every call that begins with a mate's id is answered by the home that has it,
// and what is not about one mate is made of both. Both have the same calls, those of `Api` in
// src/types.ts, and any may answer with a promise.
//
// The cloud may be slow, out of reach or signed out. Nothing about this Mac ever waits for it.
//
//   mac, cloud  the two homes: `state()` and their calls; mac also `has(id)`
//   pairs       { read, write }: the mates with a side in both, which pairs.cjs answers for
//   summaries   summaries.cjs: what an AI that takes over a chat is told
//   back        pairs.cjs: how long Casuro is in reach again before it answers; left out, ten seconds
//   avatars     avatars.cjs: a mate of either home names its own avatar by an id, and the window gets its pictures
//   apps        local-apps/index.cjs: the apps of both homes. Left out, there are only the cloud's
//   preview     app-preview.cjs: an app's working copy, in a view of the window
//   send        (channel, ...args) to the window; `changed`: the state is to be told again

const { createActivity, within } = require("./activity.cjs");
const { createPairs } = require("./pairs.cjs");

const of = (group, names) => names.map((n) => `${group}.${n}`);
const MATE = ["chat", "older", "update", "remove", "send", "stop", "seen", "clearChat", "known", "forget", "notes", "saveNotes", "routines", "saveRoutine", "removeRoutine", "runRoutine", "openFiles",
  ...of("screen", ["get", "connect"]),
  ...of("phone", ["get", "calls", "said", "check", "addCard", "askAdminForCard", "search", "buy", "cancelRequest", "switchOff", "verify", "forgetPhone", "setPin", "clearPin"])];
/** Apps, of either home. */
const APPS = [
  ...of("apps", ["create", "cover", "get", "chat", "older", "send", "stop", "seen", "answer", "publish", "retry", "rename", "pause", "resume", "remove", "openWeb", "openFolder", "getKit", "setHost", "setRuns"]),
  ...of("appSettings", ["open", "close", "olderVersions", "restore", "connectGithub", "pickGithub", "cancelGithub", "retryGithub", "disconnectGithub", "saveSecret", "removeSecret", "setWho", "addPerson", "setPersonRole", "removePerson"])];
/** What only Mates Cloud has. */
const CLOUD = ["signIn", "signOut", "useServer", "openWorkspace", "makeOrganization", "takeStep", "accountDeletion", "deleteAccount",
  ...of("screen", ["write", "close"]), // of a line `connect` opened
  ...of("settings", ["get", "close", "openWeb", "calls", "spent", "moveCredits", "setModel", "chooseModel", "setSkill", "saveSkill", "archiveSkill", "skillFile", "readSkillFile", "renameOrganization", "chooseLogo", "deleteOrganization", "invite", "inviteLink", "resendInvite", "setRole", "setDisabled", "removeMember", "setOwnerOnly", "setLimit", "channels", "log", "invoices", "setOverageLimit", "setPhoneApproval", "declinePhone", "switchOffPhone", "createKey", "deactivateKey", "deleteKey", "connectAgent", "setAgent", "newAgentCode", "removeAgent"]),
  ...of("projects", ["create", "rename", "archive", "people", "board", "leave", "addCard", "changeCard", "moveCard", "startCard", "removeCard"])];

/** What a home says that begins with a mate's id. */
const OF_A_MATE = new Set(["on:item", "on:cleared", "on:notes", "on:routines", "on:page", "on:phone", "on:calls", "on:screen"]);
const OF_AN_APP = new Set(["on:app", "on:appSettings", "on:item", "on:cleared"]);
const EMPTY_PAGE = { url: "", title: "", loading: false, canBack: false, canForward: false };
const missing = () => { throw new Error("This is not available here."); };
/** The function of a home for a channel: "chat", or "phone.get" for one of a group. */
function at(home, channel) {
  const [group, name] = channel.split("."), owner = name ? home[group] : home, fn = owner?.[name || group];
  return typeof fn === "function" ? fn.bind(owner) : missing;
}
/** What the cloud has while it cannot say: nothing, and it is out of reach. */
const GONE = { mates: [], needs: [], can: {}, account: null, link: "offline", models: [], apps: null, projects: null, outside: null };
const PATIENCE = 300, LIMIT = 25_000;

function createBackends({ mac, cloud, avatars, apps, preview, send, changed, pairs: keep = { read: () => [], write() {} }, summaries, back }) {
  const homes = { mac, cloud };
  /** Trouble in there must not take this Mac's mates out of the window. */
  const inCloud = () => { try { return cloud.state(); } catch (e) { console.error(`[mates] the cloud could not say how it stands: ${e.message}`); return GONE; } };
  const pairs = createPairs({ mac, cloud, inCloud, keep, send, changed, through: at, back, ...(summaries ? { tell: summaries.tell, forget: summaries.forget } : {}) });
  /** Another model or side was picked: what it would be told is made ready while its owner writes. */
  const picks = new Map(); // id -> a word for its last pick: what an earlier one, or one a message has gone out for, would be told is of no use
  async function prepare(id) {
    const pick = Symbol(id);
    picks.set(id, pick);
    try { const what = await pairs.untold(id); if (picks.get(id) === pick) summaries.prepare(id, what); }
    catch (e) { console.error(`[mates] what ${id} is told could not be made ready: ${e.message}`); } // it is made when a message is sent
    finally { if (picks.get(id) === pick) picks.delete(id); }
  }
  /** Which home has this mate. One nobody has is refused, and never tried on the other. */
  function homeOf(id) {
    if (typeof id === "string" && mac.has(id)) return mac;
    if (typeof id === "string" && inCloud().mates.some((m) => m.id === id)) return cloud;
    throw new Error("There is no such mate.");
  }

  // ---- what the plans have used: a list of each home, told as one

  const used = { mac: [], cloud: [] };
  /** Grok is one row: what its plan has used, by its program here, or without that what it was sent. */
  const usage = () => {
    const there = inCloud().account ? used.cloud : [], tasks = there.find((r) => r.id === "grok")?.tasks, grok = used.mac.find((r) => r.id === "grok");
    return [...used.mac.map((r) => (r === grok && r.setup && tasks !== undefined ? { ...r, tasks } : r)), ...(grok ? there.filter((r) => r.id !== "grok") : there)];
  };
  const ask = (name, ms) => Promise.all(Object.entries(homes).map(([id, home]) => within((async () => { used[id] = await at(home, `usage.${name}`)(); })(), ms, () => {})));

  const did = (home) => ({ get(cursor) { const page = homes[home].activity.get(cursor), mine = (p) => ({ ...p, rows: pairs.mapped(home, p.rows).map((r) => (apps && r.appId ? { ...r, appId: apps.idOf(r.appId) } : r)) }); return page.then ? page.then(mine) : mine(page); } });
  const activity = createActivity({
    homes: () => ({ mac: did("mac"), cloud: inCloud().account ? did("cloud") : null }),
    on: () => send("on:activity"),
  });

  /** The server's id of a mate of the window, or why it has none. */
  function shareable(id) {
    if (!cloud.signedIn()) throw new Error("Sign in to share this mate.");
    const there = inCloud().mates.find((m) => pairs.idOf("cloud", m.id) === id)?.id ?? pairs.cloudOf(id);
    if (!there) { homeOf(id); throw new Error("This mate is only on this Mac, so it cannot be shared."); }
    return there;
  }

  const handlers = {
    ...Object.fromEntries(MATE.map((channel) => [channel, async (id, ...args) => await (pairs.handle(channel, id, args) ?? at(homeOf(id), channel)(id, ...args))])),
    ...Object.fromEntries(CLOUD.map((channel) => [channel, async (...args) => await at(cloud, channel)(...args)])),
    ...Object.fromEntries(APPS.map((channel) => [channel, async (...args) => await at(apps ? { apps: apps.calls, appSettings: apps.settings } : cloud, channel)(...args)])),
    create: async (mate) => await pairs.create(mate ?? {}),
    "mateShare.get": async (id) => await cloud.mateShare.get(shareable(id)),
    /** Gives the link, which main.cjs puts on the clipboard. */
    "mateShare.copy": async (id, text) => await cloud.mateShare.publish(shareable(id), String(text ?? "")),
    "mateShare.prepare": async (id, text) => void (await cloud.mateShare.prepare(shareable(id), String(text ?? ""))),
    "mateShare.stop": async (id) => await cloud.mateShare.stop(shareable(id)),
    standIn: async (id) => pairs.standIn(id),
    drafting: async (id, has) => { if (typeof id === "string") pairs.drafting(id, has); },
    /** A need that is not there any more was answered already, here or elsewhere. */
    answer: async (needId, reply) => { const has = ({ needs }) => needs.some((n) => n.id === needId), home = has(mac.state()) ? mac : has(inCloud()) ? cloud : null; if (home) await home.answer(needId, reply); },
    // Hiding is always fine: a screen going away says so after its mate is gone.
    "browser.show": async (id, rect) => { const paired = pairs.handle("browser.show", id, [rect]); if (paired) await (rect ? paired : paired.catch(() => {})); else if (rect) await at(homeOf(id), "browser.show")(id, rect); else await (mac.has(id) ? mac : cloud).browser?.show(id, null); },
    "browser.go": async (id, where) => await (pairs.handle("browser.go", id, [where]) ?? at(homeOf(id), "browser.go")(id, where)),
    "browser.page": async (id) => { const paired = pairs.handle("browser.page", id, []); if (paired) return await paired.catch(() => EMPTY_PAGE); const { browser } = homeOf(id); return browser ? await browser.page(id) : EMPTY_PAGE; },
    /** A live call is Casuro's, for a mate of this Mac too: with the one it has there under this id, or with none. So it is for an app's builder: null. */
    openCall: async (id, offer) => { if (id !== null) homeOf(id); return await cloud.openCall(inCloud().mates.find((m) => pairs.idOf("cloud", m.id) === id)?.id ?? null, offer ?? {}); },
    "apps.preview.show": async (id, rect) => await preview.show(id, rect),
    "apps.preview.reload": async (id) => await preview.reload(id),
    "apps.preview.go": async (id, where) => await preview.go(id, where),
    "apps.preview.still": async (id) => await preview.still(id),
    ...Object.fromEntries(["stop", "start", "usage"].map((n) => [`apps.preview.${n}`, async (id) => await apps.view[n](id)])),
    /** As last read, at once. A first reading that takes longer comes as news. */
    "usage.get": async () => { await ask("get", PATIENCE); return usage(); },
    ...(avatars ? Object.fromEntries(["makers", "start", "own", "redraft", "choose", "again", "drop"].map((n) => [`avatars.${n}`, async (...args) => await avatars[n](...args)])) : {}),
    "usage.refresh": async () => { await ask("refresh", LIMIT); return usage(); },
    "activity.get": async (cursor) => await activity.get(cursor),
  };
  if (summaries) {
    const { update, send: say, remove: end } = handlers;
    handlers.update = async (id, patch) => { const was = pairs.homeOf(id); await update(id, patch); if (["home", "agent"].some((k) => patch?.[k] !== undefined) || (was && pairs.homeOf(id) !== was)) void prepare(id); };
    handlers.send = async (id, ...args) => { picks.delete(id); await say(id, ...args); };
    handlers.remove = async (id) => { await end(id); picks.delete(id); summaries.forget(id); };
  }
  /** A card names the chat of its work by the server's id of the mate; the window may know that mate by another, or not at all. */
  const cards = (list) => list.map((c) => { const chat = c.work?.chat; if (!chat || chat.url) return c; const mateId = pairs.idOf("cloud", chat.mateId); return { ...c, work: { ...c.work, chat: mateId ? { ...chat, mateId } : undefined } }; });
  const board = handlers["projects.board"];
  handlers["projects.board"] = async (id) => cards(await board(id));
  const remove = handlers["apps.remove"];
  handlers["apps.remove"] = async (id) => { await remove(id); preview.close(id); preview.close(`${id}:live`); };

  const looks = (rows) => (avatars ? rows.map((m) => ({ ...m, avatar: m.avatar ? avatars.of(m.avatar) : null })) : rows);
  const closePreviews = () => (apps ? preview.closeAll((id) => !apps.here(id)) : preview.closeAll()); // one served by this Mac is nobody's
  let who = null, over = false; // whose the cloud's numbers and rows are, and whether they are only to be looked at
  return {
    /** Both homes' part of `State`. */
    state() {
      pairs.check();
      const m = mac.state(), c = inCloud(), now = c.account ? c.account.workspaceId : null;
      if (over !== (over = c.link === "ended") && over) closePreviews(); // a working copy is open for who is signed in
      if (now !== who) {
        if (who && !now) pairs.inBoth().forEach((id) => summaries?.forget(id)); // signed out: what was said there is not kept here
        who = now;
        used.cloud = [];
        closePreviews(); // what a working copy keeps is of who was signed in
        setImmediate(() => { send("on:usage", usage()); activity.forget(); });
      }
      return {
        mates: looks(pairs.mates({ mac: m.mates, cloud: c.mates }, { mac: m.can, cloud: c.can })), needs: [...pairs.mapped("mac", m.needs), ...pairs.mapped("cloud", c.needs)].sort((a, b) => a.at - b.at),
        cloud: { link: c.link, account: c.account, models: c.models, ...(c.server ? { server: c.server } : {}) }, apps: apps ? apps.rows(c) : c.apps ?? null, projects: c.projects ?? null, outside: c.outside ?? null,
      };
    },
    /** What a home, by its name, has to say to the window. */
    tell(home, channel, ...args) {
      if (home === "mac" && channel === "on:cleared") summaries?.forget(pairs.keyOf(args[0]));
      if (OF_A_MATE.has(channel) && pairs.tell(home, channel, ...args)) return;
      if (home === "cloud" && apps && OF_AN_APP.has(channel) && apps.tell(channel, ...args)) return;
      if (channel === "on:board") return send(channel, args[0], cards(args[1]));
      if (channel !== "on:usage") return send(channel, ...args);
      used[home] = args[0];
      send(channel, usage());
    },
    /** The id the window knows a home's mate by; null: it does not see that one now. */
    idOf: pairs.idOf,
    elsewhere: pairs.elsewhere,
    beforeSend: pairs.beforeSend,
    /** The window is gone, or its page is loaded anew: what it said of its boxes no longer holds. */
    noDrafts: () => pairs.drafting(),
    keyOf: pairs.keyOf,
    onMac: pairs.onMac,
    sideOf: pairs.sideOf,
    hostOf: pairs.hostOf,
    hostHere: pairs.hostHere,
    cloudOf: pairs.cloudOf,
    /** Everything the window's calls about mates, apps and the cloud need, by channel. */
    handlers,
  };
}

module.exports = { createBackends };
