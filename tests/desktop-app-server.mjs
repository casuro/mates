// The server's part in apps that are built on a Mac (apps/web/convex/microApps/localWork.ts), beside desktop-cloud-server.mjs: what it keeps of an app, one
// turn at a time, a save refused once its parent is not the newest, and bundles at addresses of their own.

import fs from "node:fs";
import path from "node:path";

/** `s`: standIn(). `dir`: where the bundles are kept. Answers with { handles(name, args), does(name, args), apps, after }. */
export function appServer(s, dir) {
  const w = { apps: new Map(), made: 0, saves: [], covers: [], uploads: 0, check: () => null, after: async () => {} };
  fs.mkdirSync(dir, { recursive: true });
  const at = (key) => path.join(dir, key.replace(/\W+/g, "-")), LIST = "microApps/apps:list", GET = "microApps/apps:get";
  /** The list and the open app say how it stands now. */
  w.tell = (a) => {
    const live = a.releases.at(-1), row = { name: a.name, status: a.status, url: live ? `https://${a.id}-app.casuro.test` : null };
    s.apps[a.id] = s.appView(a.id, { app: { ...row, ...(live ? { liveReleaseId: live._id } : {}) }, session: a.head ? { headCommit: a.head } : {}, releases: a.releases.toReversed() });
    s.set(LIST, [...s.db[LIST].filter((x) => x._id !== a.id), ...(a.deleted ? [] : [s.app(a.id, { ...row, updatedAt: a.updatedAt, host: a.host, clientId: a.clientId ?? null })])]);
    if (a.deleted) delete s.apps[a.id];
    s.tell(GET);
  };
  w.add = (more) => { const a = { id: `cloud${++w.made}`, name: "App", host: "dynamic", status: "draft", clientId: null, head: null, history: [], releases: [], claim: null, updatedAt: Date.now(), ...more }; w.apps.set(a.id, a); w.tell(a); return a; };
  const its = (id) => { const a = w.apps.get(id); return a && !a.deleted ? a : null; }, gone = { refused: "gone" };
  const busy = (a, device) => (a.claim && a.claim !== device ? { refused: "busy", by: a.claim === "cloud" ? "Mates" : "Ada's MacBook", until: Date.now() + 1000 } : null);
  const claim = ({ appId, device }) => { const a = its(appId); if (!a) return gone; const no = busy(a, device); if (no) return no; a.claim = device; return { ok: true, until: Date.now() + 180_000, head: a.head }; };
  const may = (a, { parent, commit, device }) => (!a ? gone : a.history.includes(commit) ? { ok: true, head: a.head } : busy(a, device) ?? (parent !== a.head ? { refused: "moved", head: a.head } : null));
  w.saved = (a, commit, file) => { fs.copyFileSync(file, at(`${a.id}/kept`)); a.head = commit; a.history.push(commit); a.updatedAt = Date.now(); w.tell(a); };
  const work = {
    create({ name, clientId, host }) { const known = [...w.apps.values()].find((a) => a.clientId === clientId); if (known?.deleted) throw Object.assign(new Error("ConvexError"), { data: "This app was removed." }); const a = known ?? w.add({ name, clientId, host: host ?? "dynamic" }); return { appId: a.id, sessionId: `s-${a.id}` }; },
    claim, renew: claim, release({ appId, device }) { const a = its(appId); if (a?.claim === device) a.claim = null; return null; },
    setHost({ appId, host }) { const a = its(appId); if (!a) return gone; a.host = host; w.tell(a); return { ok: true }; },
    head({ appId }) { const a = its(appId); return a && { commit: a.head, bundleUrl: a.head ? `https://files.test/${a.id}/kept` : null }; },
    saveUrls(args) { const a = its(args.appId), no = may(a, args); return no?.refused ? no : { ok: true, head: a.head, putUrl: no ? null : `https://files.test/${a.id}/in/${args.commit}` }; },
    async save(args) {
      const a = its(args.appId), no = may(a, args), file = at(`${args.appId}/in/${args.commit}`);
      if (no) return no;
      if (!fs.existsSync(file)) return { refused: "missing" };
      const why = w.check(args);
      if (why) return { refused: "check", why };
      w.saved(a, args.commit, file);
      w.saves.push(args);
      await w.after("save", a);
      return { ok: true, head: a.head };
    },
    coverUpload: ({ appId }) => (its(appId) ? "https://files.test/cover" : null), setCover: (args) => { w.covers.push(args); return { ok: true }; },
  };
  const change = (more) => ({ appId, name }) => { const a = its(appId); if (!a) throw new Error("no such app"); Object.assign(a, more(name)); w.tell(a); return null; };
  const calls = {
    create: ({ name }) => { const a = w.add({ name }); return { appId: a.id, sessionId: `s-${a.id}` }; },
    rename: change((name) => ({ name })), pause: change(() => ({ status: "paused" })), resume: change(() => ({ status: "live" })), remove: change(() => ({ deleted: true })), setChoice({ appId, model, thinkingLevel }) { its(appId).choice = { model, thinkingLevel }; s.tell("microApps/builderModel:choice"); return null; }, takePendingPrompt: () => null,
    release({ appId, expectedCommit }) { const a = its(appId), n = a.releases.length + 1; if (expectedCommit && expectedCommit !== a.head) throw Object.assign(new Error("ConvexError"), { data: "The app has a newer version than the one you have. Take it in, then publish." }); a.releases.push({ _id: `r${n}`, number: n, commit: a.head, status: "live", createdAt: Date.now(), updatedAt: Date.now() }); a.status = "live"; w.tell(a); return { releaseId: `r${n}` }; },
  };
  s.db["microApps/builderModel:choice"] = ({ appId }) => (w.apps.has(appId) ? w.apps.get(appId).choice ?? { model: "casuro/auto" } : null);
  const nameOf = (name) => /^microApps\/(localWork|apps|releases|builderModel):(\w+)$/.exec(name);
  w.handles = (name, args) => { const m = nameOf(name); return Boolean(m && (m[1] === "localWork" || (Object.hasOwn(calls, m[2]) && (m[2] === "create" ? w.creates : w.apps.has(args?.appId))))); };
  w.does = (name, args) => { const [, file, fn] = nameOf(name); return (file === "localWork" ? work : calls)[fn](args); };
  const { fetch } = s;
  s.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.host !== "files.test") return fetch(input, init);
    if (s.down) throw new TypeError("no connection");
    if (url.pathname === "/cover") return Response.json({ storageId: "picture1" });
    const file = at(url.pathname.slice(1));
    if (init.method === "PUT") { fs.writeFileSync(file, Buffer.from(init.body)); w.uploads++; await w.after("upload"); return new Response(null); }
    return new Response(fs.readFileSync(file));
  };
  return w;
}
