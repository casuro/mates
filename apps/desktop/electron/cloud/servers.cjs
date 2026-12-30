// The server this app is signed in to: Mates Cloud, or one of the person's own. All of it is public: the web app sends the same values
// to every visitor. Both have one shape, and nothing else here knows which of the two it is.
//
//   appUrl, convexUrl   where it is
//   clerkKey            of Mates Cloud: whose sign-in it takes. One of the person's own has none (password-session.cjs)
//   key                 what names it in whatever is kept here of it (`keyOf`). Without one, its sign-in key
//   browser             one of the person's own that is signed in to in the browser (browser-sign-in.cjs). An older one takes only an email and its password
//   name, own           for the window. The name of one of the person's own is its organization's, which the server tells once somebody is signed in (index.cjs)

const fs = require("node:fs");

const CLOUD = { id: "cloud", name: "Mates Cloud", appUrl: "https://app.getmates.co", convexUrl: "https://impressive-lapwing-93.convex.cloud", clerkKey: "pk_live_Y2xlcmsuZ2V0bWF0ZXMuY28k" };

/** Where a server says what it is: apps/web/src/app/.well-known/mates.json/route.ts. */
const CARD = "/.well-known/mates.json";
const LONGEST = 20_000;
const NOT_ONE = "That is not a Mates server, or it is too old for this app.";
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/i;

const keyOf = (server) => server.key ?? server.clerkKey;

/** Whether an address may be asked: over https, or on this computer. */
function safe(url) { try { const u = new URL(url); return u.protocol === "https:" || (u.protocol === "http:" && LOCAL.test(u.hostname)); } catch { return false; } }

/** The address a person typed, as an origin, or an Error that says what is wrong with it. */
function originOf(text) {
  const said = String(text || "").trim(), local = LOCAL.test(said.split(/[:/]/)[0]);
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(said) ? said : `${local ? "http" : "https"}://${said}`); } catch { throw new Error("That is not a web address."); }
  if (!safe(u.href)) throw new Error("The address must start with https://, unless the server is on this computer.");
  if (u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw new Error("Write only the server's address, with nothing after it.");
  return u.origin;
}

/** Asks a server what it is. Nothing of this app is sent to it. */
async function findServer(text, fetch = globalThis.fetch) {
  const appUrl = originOf(text);
  if (appUrl === CLOUD.appUrl) return CLOUD;
  let res; try { res = await fetch(`${appUrl}${CARD}`, { redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) }); } catch { throw new Error("The server did not answer. Check the address and your connection."); }
  if (res.status >= 500) throw new Error("The server did not answer. Check the address and your connection.");
  let card = null; try { const said = res.ok ? await res.text() : ""; if (said.length <= LONGEST) card = JSON.parse(said); } catch { /* not a card */ }
  const server = card?.mates === 1 && card.signIn === "password" && made(appUrl, card.convexUrl, card);
  if (!server) throw new Error(NOT_ONE);
  return server;
}

/** What a server is called until it has said its name: the first part of its address, or all of one that is a number. */
function shortOf(appUrl) { const { hostname } = new URL(appUrl); return /^[\d.]+$|^\[/.test(hostname) ? hostname : hostname.split(".")[0]; }

/** One of the person's own, or null when what it said of itself cannot be right. `name`: the last one it is known by. */
function made(appUrl, convexUrl, { name, browser } = {}) {
  if (typeof convexUrl !== "string" || !safe(convexUrl)) return null;
  const convex = convexUrl.replace(/\/+$/, "");
  // An older version kept the whole address where there was no name.
  const called = typeof name === "string" && name !== new URL(appUrl).host ? name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  // Every own server knows its first admin by the same id, so the key says which server it is.
  return { id: "own", own: true, key: `own ${convex}`, name: called || shortOf(appUrl), appUrl, convexUrl: convex, ...(browser === true && { browser: true }) };
}

/** The server picked the last time, from `file`, or null. */
function keptServer(file) {
  try { const { appUrl, convexUrl, ...known } = JSON.parse(fs.readFileSync(file, "utf8")); return safe(appUrl) ? made(new URL(appUrl).origin, convexUrl, known) : null; } catch { return null; }
}

/**
 * Another server to try a run from source against, in the names the iPhone app uses:
 * MATES_CLOUD_APP_URL, MATES_CLOUD_CONVEX_URL, MATES_CLOUD_CLERK_KEY. The installed app never reads them.
 */
function serverFor(env = process.env, fromSource = Boolean(process.defaultApp)) {
  const [appUrl, convexUrl, clerkKey] = [env.MATES_CLOUD_APP_URL, env.MATES_CLOUD_CONVEX_URL, env.MATES_CLOUD_CLERK_KEY];
  return fromSource && appUrl && convexUrl && clerkKey ? { ...CLOUD, appUrl: appUrl.replace(/\/+$/, ""), convexUrl, clerkKey } : CLOUD;
}

/** Where a Clerk key's sign-in lives: the key is its address, written in base64 with a `$` behind it. */
function clerkUrl(key) {
  const host = Buffer.from(String(key).replace(/^pk_(test|live)_/, ""), "base64").toString("utf8").replace(/\$$/, "");
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error("The sign-in key names no address.");
  return `https://${host}`;
}

module.exports = { CLOUD, serverFor, keptServer, findServer, keyOf, safe, clerkUrl };
