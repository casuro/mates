import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalQuery } from "../_generated/server";
import { decryptSecret } from "../lib/keycrypto";
import type { WrappedLock } from "../lib/vault";
import { base64url } from "./access";
import { microAppsEnabled } from "./flag";
import type { HandlerDeps } from "./http";
import { hmacHex } from "./jobs";
import { fillFormat, injectionProblem, isHeld, KEY_SLOT, slotValue, BASIC_KEY_SLOT, type NeededSecret } from "./secrets";

// An owner's key in a preview whose machine's provider cannot add headers
// to requests on their way out (Flue: sandboxes/providers, setHeaderRules).
//
// The machine holds a pass instead of the key: which app, which key and
// until when, signed here. The starter's keyFetch sends such a request to
// /api/micro-apps/key.relay with the pass, and this adds the key as the
// header rules do: the preview's value, in the declared header, over HTTPS
// to the declared host and nowhere else. What is declared and saved is read
// at every call, so a key taken back stops working at once, pass or not.
//
// A published app does not use this: its keys go through Fly's Tokenizer
// (keyLock.ts), which only takes requests from Fly machines.

/** Marks a pass, so the starter's keyFetch knows to use the relay. */
export const RELAY_PREFIX = "casuro-relay:";
/** On the way in, the request to make; on the way out, that the answer is the service's own. */
export const RELAY_HEADER = "x-casuro-relay";

const HOUR = 60 * 60 * 1000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

type Pass = { app: string; name: string; exp: number };

// Signed with the secret Convex and the gateway share, as the clock's calls
// are (jobs.ts); its own first word keeps the two from passing for each other.
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const signature = (secret: string, body: string) => hmacHex(secret, `key-relay.${body}`);

/**
 * A pass for one key of one app's preview, good for two to three hours. It
 * is the same all through an hour, so writing the preview's variables again
 * changes nothing until it has to.
 */
export async function relayPass(secret: string, appId: string, name: string, now: number): Promise<string> {
  const pass: Pass = { app: appId, name, exp: (Math.floor(now / HOUR) + 3) * HOUR };
  const body = base64url(new TextEncoder().encode(JSON.stringify(pass)));
  return `${RELAY_PREFIX}${body}.${await signature(secret, body)}`;
}

/** What a pass says, or null when it is not one of ours or its time is up. */
export async function readPass(secret: string, token: string, now: number): Promise<Pass | null> {
  const [body, signed, ...rest] = token.split(".");
  if (!body || !signed || rest.length > 0) return null;
  const expected = await signature(secret, body);
  if (signed.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= signed.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  const pass = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as Pass;
  return pass.exp > now ? pass : null;
}

/** A pass for every key the header rules would carry: declared with a host, and with a preview value. */
export async function relayPasses(
  appId: string,
  needed: NeededSecret[],
  owner: Set<string>,
  secret: string | undefined,
  now: number,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!secret) return out;
  for (const s of needed) {
    if (owner.has(s.name) && !injectionProblem(s)) out[s.name] = await relayPass(secret, appId, s.name, now);
  }
  return out;
}

/** A declared key of an app's preview as it is now, sealed; null when there is none to use. */
export const relayKey = internalQuery({
  args: { appId: v.id("microApps"), name: v.string() },
  handler: async (ctx, { appId, name }): Promise<{ declared: NeededSecret; cipher: string } | null> => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted" || !microAppsEnabled(app.organizationId)) return null;
    const declared = (app.neededSecrets ?? []).find((s) => s.name === name);
    if (!declared || injectionProblem(declared)) return null;
    const row = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", app._id).eq("space", "preview").eq("name", name))
      .unique();
    return row && row.source === "owner" && !isHeld(row, app.neededSecrets) ? { declared, cipher: row.cipher } : null;
  },
});

const fail = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

// About the connection to us, not the request to the service.
const HOP_HEADERS = ["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "expect", "accept-encoding"];

/** Names that only mean something inside a private network. */
const PRIVATE_HOST = /\.(internal|local|localhost|lan|home|corp|intranet|arpa|flycast)$/;

type Asked = { url: URL; method: string; headers: Headers };

/** The request an app asked to have made, or null when it is not one. */
export function askedRequest(header: string | null): Asked | null {
  if (!header) return null;
  try {
    const asked = JSON.parse(new TextDecoder().decode(fromBase64Url(header))) as { url: string; method: string; headers: [string, string][] };
    if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(asked.method)) return null;
    return { url: new URL(asked.url), method: asked.method, headers: new Headers(asked.headers) };
  } catch {
    return null;
  }
}

// Shorter than this it is no key, and would be found in ordinary text.
const MIN_HIDDEN = 8;
const STAR = "*".charCodeAt(0);

/** The answer's body with every one of `secrets` starred out, passed on as it comes. */
export function withoutSecrets(secrets: Uint8Array[]): TransformStream<Uint8Array, Uint8Array> {
  let held: Uint8Array = new Uint8Array(0);
  /** How many bytes of `secret` stand at `at`, up to the end of `bytes`; 0 when something else does. */
  const standing = (bytes: Uint8Array, at: number, secret: Uint8Array) => {
    let n = 0;
    while (n < secret.length && at + n < bytes.length && bytes[at + n] === secret[n]) n++;
    return n === secret.length || at + n === bytes.length ? n : 0;
  };
  return new TransformStream({
    transform(chunk, out) {
      const bytes = new Uint8Array(held.length + chunk.length);
      bytes.set(held);
      bytes.set(chunk, held.length);
      let at = 0;
      scan: while (at < bytes.length) {
        for (const secret of secrets) {
          const n = standing(bytes, at, secret);
          if (n === secret.length) {
            bytes.fill(STAR, at, at + n);
            at += n;
            continue scan;
          }
        }
        // Perhaps the start of one: it waits for the next chunk.
        if (secrets.some((secret) => standing(bytes, at, secret) > 0)) break;
        at++;
      }
      held = bytes.slice(at);
      if (at > 0) out.enqueue(bytes.slice(0, at));
    },
    flush(out) {
      if (held.length > 0) out.enqueue(held);
    },
  });
}

/**
 * POST /api/micro-apps/key.relay, from an app's own server in its preview.
 *
 * Answers what the service answered, marked with RELAY_HEADER; an answer
 * without the mark is a refusal of ours, with the reason in `error`.
 */
export async function handleKeyRelay(deps: HandlerDeps, request: Request): Promise<Response> {
  const secret = (deps.env ?? process.env).MICRO_APPS_GATEWAY_SECRET;
  const token = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const pass = secret && token ? await readPass(secret, token, Date.now()).catch(() => null) : null;
  if (!pass) return fail(401, "This preview's use of the key has run out. Reload the builder page to renew it.");
  const asked = askedRequest(request.headers.get(RELAY_HEADER));
  if (!asked) return fail(400, "Not a request that can be passed on");

  const key = (await deps.runQuery(internal.microApps.keyRelay.relayKey, { appId: pass.app, name: pass.name })) as {
    declared: NeededSecret;
    cipher: string;
  } | null;
  if (!key) return fail(403, `${pass.name} is not set for the preview, waits for the owner to allow its host in Secrets, or casuro.json no longer names one`);
  const { declared } = key;
  const { url } = asked;
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hostname !== declared.host || PRIVATE_HOST.test(url.hostname)) {
    return fail(403, `${pass.name} is only sent to https://${declared.host}`);
  }

  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return fail(413, "Request too large");
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) return fail(413, "Request too large");

  const decrypt =
    deps.decrypt ??
    ((cipher: string) =>
      decryptSecret(cipher, async (keyId) => (await deps.runQuery(internal.vault.keys.lockRow, { keyId })) as WrappedLock | null));
  const value = await decrypt(key.cipher);
  // Checked here, since the runtime's own error for it quotes the value.
  if (!/^[\t\x20-\x7e\x80-\xff]*$/.test(value)) return fail(403, `${pass.name} holds a character that cannot be sent in a header`);
  for (const name of HOP_HEADERS) asked.headers.delete(name);
  asked.headers.set(declared.header ?? "Authorization", fillFormat(declared.format ?? KEY_SLOT, value));

  let answer: Response;
  try {
    answer = await fetch(url.href, {
      method: asked.method,
      headers: asked.headers,
      // Never followed here: the next address may be another host.
      redirect: "manual",
      ...(body.byteLength > 0 && asked.method !== "GET" && asked.method !== "HEAD" ? { body } : {}),
    });
  } catch {
    return fail(502, `${declared.host} could not be reached`);
  }
  const headers = new Headers(answer.headers);
  // The body was unpacked on its way here.
  for (const name of ["content-encoding", "content-length", "transfer-encoding", "connection"]) headers.delete(name);
  // A service may repeat the key it was sent: the app is not to have it.
  const secrets = [value, slotValue(BASIC_KEY_SLOT, value)].filter((secret) => secret.length >= MIN_HIDDEN);
  for (const [name, text] of [...headers]) {
    if (secrets.some((secret) => text.includes(secret))) headers.delete(name);
  }
  headers.set(RELAY_HEADER, "1");
  const empty = asked.method === "HEAD" || [204, 205, 304].includes(answer.status);
  const hidden = secrets.map((secret) => new TextEncoder().encode(secret));
  return new Response(empty || !answer.body ? null : answer.body.pipeThrough(withoutSecrets(hidden)), { status: answer.status, headers });
}

