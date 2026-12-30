// What the stand-in server knows for the settings window of one app, "a1", and what changing it there does.
const sha = (n) => String(n).repeat(40).slice(0, 40), HOUR = 3_600_000;

function answers() {
  const at = Date.now(), commit = (n, message) => ({ _id: `k${n}`, sha: sha(n), message, files: [], at: at - (9 - n) * 26 * HOUR });
  const only = (value, other) => ({ appId }) => (appId === "a1" ? value : other), none = { page: [], isDone: true, continueCursor: "" };
  return {
    "microApps/apps:commits": ({ appId, cursor }) => (appId !== "a1" ? none : cursor ? { ...none, page: [commit(1, "Set up the guest list")] } : { page: [commit(4, "Show who is bringing what"), commit(3, "Guests can add a plus one"), commit(2, "Send a reminder the day before")], isDone: false, continueCursor: "older" }),
    "microApps/localWork:state": only({ commit: sha(4), host: "cloud", claim: null, restores: true }, null),
    "microApps/github:forApp": { configured: true, signedIn: false, repo: null },
    "microApps/secrets:listSecrets": [{ name: "MAIL_KEY", space: "preview", source: "owner", updatedAt: at }],
    "microApps/members:listMembers": [{ _id: "p1", email: "ada@example.com", role: "admin", joined: true, createdAt: at }],
  };
}

/** Undefined when it is none of these. */
function change(s, name, a) {
  const edit = (list, make) => { s.set(`microApps/${list}`, make(s.db[`microApps/${list}`])); return null; };
  const repo = (more) => edit("github:forApp", (v) => ({ ...v, repo: more && { fullName: "corner-bakery/guest-list", htmlUrl: "https://github.com/corner-bakery/guest-list", state: "pushed", lastPushedCommit: sha(4), lastPushedAt: Date.now(), lastError: null, stoppedReason: null, ...more } }));
  switch (name.replace("microApps/", "")) {
    case "localWork:restore": return { ok: true, head: sha(5) };
    case "github:accounts": return { accounts: [{ installationId: 1, login: "ada-lee", type: "User", avatarUrl: "https://img.test/a.png" }, { installationId: 2, login: "corner-bakery", type: "Organization", avatarUrl: "https://img.test/b.png" }] };
    case "github:connect": case "github:retry": return repo({});
    case "github:disconnect": return repo(null);
    case "secrets:setSecret": return edit("secrets:listSecrets", (l) => [...l.filter((k) => k.name !== a.name || k.space !== a.space), { name: a.name, space: a.space, source: "owner", updatedAt: Date.now() }]);
    case "secrets:deleteSecret": return edit("secrets:listSecrets", (l) => l.filter((k) => k.name !== a.name || k.space !== a.space));
    case "members:invite": return edit("members:listMembers", (l) => (l.some((m) => m.email === a.email) ? l.map((m) => (m.email === a.email ? { ...m, role: a.role } : m)) : [...l, { _id: `p${l.length + 1}`, email: a.email, role: a.role, joined: false, createdAt: Date.now() }]));
    case "members:removeMember": return edit("members:listMembers", (l) => l.filter((m) => m._id !== a.memberId));
  }
}

module.exports = { answers, change };
