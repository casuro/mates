import type { ServerConnection } from "./connection-types";

// A Mates server somebody hosts themselves: whether an address may be asked,
// and what the server says it is. The rules and the words are those of the
// Mac app (apps/desktop/electron/cloud/servers.cjs); change them together.
// Pure, with fetch handed in; tests/mobile-servers.test.mjs.

/** Where a server says what it is: apps/web/src/app/.well-known/mates.json/route.ts. */
export const CARD = "/.well-known/mates.json";
export const FAR = "The server did not answer. Check the address and your connection.";
export const NOT_ONE = "That is not a Mates server, or it is too old for this app.";
const LONGEST = 20_000;
const WAIT = 15_000;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/i;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Over https. `local`: over http too, to this computer, for trying a server out from the Simulator. */
function safe(url: string, local: boolean): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (local && u.protocol === "http:" && LOCAL.test(u.hostname));
  } catch {
    return false;
  }
}

/** The address a person typed, as an origin, or an Error that says what is wrong with it. */
export function originOf(text: string, local = false): string {
  const said = text.trim();
  const here = local && LOCAL.test(said.split(/[:/]/)[0]);
  let u: URL;
  try {
    if (!said) throw new Error();
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(said) ? said : `${here ? "http" : "https"}://${said}`);
  } catch {
    throw new Error("That is not a web address.");
  }
  if (!safe(u.href, local)) throw new Error("The address must start with https://.");
  if (u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) {
    throw new Error("Write only the server's address, with nothing after it.");
  }
  // Not `u.origin`, which not every phone's URL has.
  return `${u.protocol}//${u.host}`;
}

/** The server's address without the https://, to show. */
export const hostOf = (url: string): string => new URL(url).host;

/** What a server is called until it has said its name: the first part of its address, or all of one that is a number. */
function shortOf(appUrl: string): string {
  const { hostname } = new URL(appUrl);
  return /^[\d.]+$|^\[/.test(hostname) ? hostname : hostname.split(".")[0];
}

/** The answer's text, or null for one that is longer than a card can be, without reading all of it. */
async function shortText(res: Response): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) {
    const said = await res.text();
    return said.length <= LONGEST ? said : null;
  }
  const words = new TextDecoder();
  let said = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return said + words.decode();
    said += words.decode(value, { stream: true });
    if (said.length > LONGEST) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
  }
}

/** Runs `ask` with a signal that ends it after `wait`, the reading of the answer too. */
export async function within<T>(wait: number, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), wait);
  try {
    return await ask(stop.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** What the card says, as a connection; null when it cannot be right. */
export function serverFrom(appUrl: string, card: unknown, local = false): ServerConnection | null {
  const said = card as { mates?: unknown; signIn?: unknown; convexUrl?: unknown; name?: unknown; phone?: unknown } | null;
  if (said?.mates !== 1 || said.signIn !== "password") return null;
  if (typeof said.convexUrl !== "string" || !safe(said.convexUrl, local)) return null;
  const convexUrl = said.convexUrl.replace(/\/+$/, "");
  const name = typeof said.name === "string" ? said.name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  // Every own server knows its first admin by the same id, so the key says which server it is.
  return { kind: "server", key: `own ${convexUrl}`, name: name || shortOf(appUrl), appUrl, convexUrl, browser: said.phone === true };
}

/** Asks a server what it is. Nothing of this app is sent to it, and it cannot send the question on to another address. */
export async function findServer(
  text: string,
  { fetch, cloudUrl, local = false, wait = WAIT }: { fetch: Fetch; cloudUrl?: string; local?: boolean; wait?: number },
): Promise<ServerConnection> {
  const appUrl = originOf(text, local);
  if (appUrl === cloudUrl) throw new Error("That is Mates Cloud. Go back and press Sign in.");
  let status = 0;
  let said: string | null = null;
  try {
    await within(wait, async (signal) => {
      const res = await fetch(`${appUrl}${CARD}`, { redirect: "manual", credentials: "omit", headers: { accept: "application/json" }, signal });
      status = res.status;
      if (res.ok) said = await shortText(res);
    });
  } catch {
    throw new Error(FAR);
  }
  if (status >= 500) throw new Error(FAR);
  let server: ServerConnection | null = null;
  try {
    server = said ? serverFrom(appUrl, JSON.parse(said), local) : null;
  } catch {
    // Not a card.
  }
  if (!server) throw new Error(NOT_ONE);
  return server;
}
