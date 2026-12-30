// What keeps web pages in this app off this computer and its own network: the mates' browser, an app's preview, and the picture its builder gets.
// Asked for every request, not only for pages: a picture, a script or a socket reaches a printer or a server here as well as a page does.

const { isPrivate } = require("./browser-page.cjs");

/** Does it lead to this computer or its own network? A public name can point there too. A name that cannot be looked up fails by itself. */
async function leadsHome(ses, url) {
  const { protocol, hostname } = new URL(url);
  if (!/^(?:https?|wss?):$/.test(protocol)) return false; // data:, blob: and the like go nowhere
  if (isPrivate(hostname)) return true;
  const found = await ses.resolveHost(hostname).catch(() => null);
  return Boolean(found?.endpoints.some((e) => isPrivate(e.address)));
}

/**
 * For a session that shows one app: it reaches the web, and here only the app itself. `own()` is its "host:port", where its dev server, its data and
 * its hot reload socket all answer. `stay`: no page of another address either, so that a picture of the app is never one of something else.
 */
function wall(ses, own, { stay = false } = {}) {
  ses.webRequest.onBeforeRequest((d, answer) => {
    const mine = new URL(d.url).host === own();
    if (mine) return answer({});
    if (stay && d.resourceType === "mainFrame") return answer({ cancel: true });
    leadsHome(ses, d.url).then((home) => answer({ cancel: home }), () => answer({ cancel: true }));
  });
}

module.exports = { leadsHome, wall };
