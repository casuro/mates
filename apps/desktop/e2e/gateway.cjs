// The gateway in front of the apps' working copies, answered inside the app for the previews' own sessions
// (electron/app-preview.cjs gives each app one, "app-<id>"), so https addresses open a page and no name is
// looked up. As the real one does it: a visitor it does not know goes to the web app, one with a code is let in.
const { session } = require("electron");

const CODE = "once", asked = [];
const html = (title, body, status = 200) => new Response(`<!doctype html><meta charset=utf-8><title>${title}</title><style>body{font:15px system-ui;margin:24px}</style>${body}`, { status, headers: { "content-type": "text/html" } });
const to = (location) => new Response(null, { status: 302, headers: { location } });

function answers(ses) {
  let known = false;
  ses.protocol.handle("https", (req) => {
    const at = new URL(req.url), app = at.hostname.split("--preview.")[0];
    asked.push(`${at.hostname}${at.pathname}`);
    if (!at.hostname.endsWith("--preview.casuro.test")) return html("Elsewhere", "<h1>Elsewhere</h1>"); // must never be reached
    if (at.pathname === "/_casuro/callback") { if (at.searchParams.get("code") !== CODE) return html("Refused", "Refused", 403); known = true; return to(at.searchParams.get("return") || "/"); }
    if (!known) return to(`https://app.test/apps/open/${app}?${new URLSearchParams({ space: "preview", state: "s1", return: at.href })}`);
    if (at.pathname === "/list") return html("The list", "<h1>The list</h1><a href='/'>Home</a>");
    return html("Working copy", "<h1>Saturday guests</h1><p>12 seats left</p><a href='/list'>The list</a><nextjs-portal style='display:block'>error box</nextjs-portal>");
  });
}
const from = session.fromPartition, seen = new WeakSet();
session.fromPartition = (name, ...more) => { const ses = from.call(session, name, ...more); if (/^app-/.test(name) && !seen.has(ses)) { seen.add(ses); answers(ses); } return ses; };

/** What `issueHandoff` answers: the address that takes the one-time code. */
const handoff = ({ slug, space }) => ({ callbackUrl: `https://${slug}--${space}.casuro.test/_casuro/callback?code=${CODE}`, code: CODE });
module.exports = { asked, handoff };
