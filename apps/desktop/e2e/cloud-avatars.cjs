// mates/avatars on the stand-in for Mates Cloud: an elephant in every state. `server.avatarSlow`: the phone waits until `server.avatarPhone(id)`.
const fs = require("node:fs");
const path = require("node:path");

const FILES = { standing: "elephant.png", laptop: "elephant-laptop.webp", phone: "elephant-phone.webp" }, AT = "https://img.test/avatars/", UP = "https://up.test/";

function standInAvatars(server) {
  const rows = {}, uploads = []; let n = 0;
  const url = (state, id) => `${AT}${id}-${++n}/${FILES[state]}`, told = () => server.tell("mates/avatars:get"), row = (id) => { if (!rows[id]) throw new Error("This avatar is not there any more."); return rows[id]; };
  const blank = () => ({ standing: { status: "making" }, laptop: { status: "making" }, phone: { status: "making" } });
  server.avatars = rows;
  server.db["mates/avatars:get"] = ({ avatarId }) => rows[avatarId] ?? null;
  // What the list of mates says of each: null for one that has none, as a server that knows of avatars does.
  const worn = (id) => { const a = rows[id]; return a ? { avatarId: id, ...Object.fromEntries(Object.entries(a.states).map(([s, { url }]) => [s, url ?? a.states.standing.url])) } : null; };
  const dress = () => server.set("mates/index:list", server.db["mates/index:list"].map((m) => ({ ...m, avatar: worn(m.avatar?.avatarId) })));
  server.wear = (mateId, avatarId) => { server.db["mates/index:list"] = server.db["mates/index:list"].map((m) => (m._id === mateId ? { ...m, avatar: worn(avatarId) } : m)); };
  server.wornAs = worn;
  const ready = (id, state) => setTimeout(() => { if (!rows[id]) return; rows[id].states[state] = { status: "ready", url: url(state, id) }; if (Object.values(rows[id].states).every((s) => s.status === "ready")) rows[id].status = "ready"; told(); dress(); }, 100);
  server.avatarPhone = (id) => ready(id, "phone");
  const drafts = (id) => { Object.assign(row(id), { status: "drafting", drafts: [null, null, null, null], states: blank() }); setTimeout(() => { if (!rows[id]) return; Object.assign(rows[id], { status: "drafted", drafts: [0, 1, 2, 3].map(() => url("standing", id)) }); told(); }, 200); told(); };
  const does = {
    uploadUrl: () => UP,
    start: ({ words }) => { if (server.avatarNo) throw new Error(server.avatarNo); const id = `av${++n}`; rows[id] = { avatarId: id, words }; drafts(id); return id; },
    redraft: ({ avatarId }) => { drafts(avatarId); return null; },
    choose({ avatarId, pick }) { const a = row(avatarId); a.status = "making"; a.states = { ...blank(), standing: { status: "ready", url: a.drafts[pick] } }; told(); ready(avatarId, "laptop"); if (!server.avatarSlow) ready(avatarId, "phone"); return null; },
    again({ avatarId, state }) { row(avatarId).states[state].status = "making"; told(); ready(avatarId, state); return null; },
    adopt({ words }) { const id = `av${++n}`; rows[id] = { avatarId: id, words, status: "ready", drafts: [], states: Object.fromEntries(Object.keys(FILES).map((s) => [s, { status: "ready", url: url(s, id) }])) }; return id; },
    fill: () => null,
    drop({ avatarId }) { delete rows[avatarId]; told(); return null; },
  };
  // Pictures go up as Casuro's code sends them, and come down as from any site.
  const { fetch } = server, web = globalThis.fetch, at = (input) => (typeof input === "string" ? input : input.url ?? String(input));
  server.fetch = async (input, init = {}) => { if (at(input) !== UP) return fetch(input, init); uploads.push(init.body.byteLength); return Response.json({ storageId: `st${uploads.length}` }); };
  globalThis.fetch = async (input, init) => (at(input).startsWith(AT) ? new Response(fs.readFileSync(path.join(__dirname, "../public/faces", path.basename(at(input))))) : web(input, init));
  server.uploads = uploads;
  /** The answer to one of its functions, or undefined: it is not one. */
  return (name, args) => { const fn = /^mates\/avatars:(\w+)$/.exec(name)?.[1]; return fn && does[fn](args); };
}

module.exports = { standInAvatars };
