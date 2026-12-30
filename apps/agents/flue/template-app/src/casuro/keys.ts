import "server-only";
import { request } from "node:http";
import { Readable } from "node:stream";
import { platformEnv } from "./env";

// Calls to an outside service with an owner's key (a secret declared in
// casuro.json with the host it is sent to). The app never holds the key
// itself:
//
// - Published, the key's variable holds a sealed copy only Mates' key
//   proxy can open. keyFetch sends the request through the proxy, which
//   opens it and sets the declared header, for the declared host only.
// - In the preview, the variable holds a placeholder and the network edge
//   sets the header on its way out, or a pass, with which keyFetch sends the
//   request through Mates, which sets it.
//
// Either way, write the call as if the value were the key, header and all,
// and send it with keyFetch (or give keyFetcher to an SDK's fetch option).
// The value is never the key, so never show it, compare it or check its
// format. AGENTS.md ("Never") has an example.

const SEALED_PREFIX = "casuro-sealed:";
const RELAY_PREFIX = "casuro-relay:";
const RELAY_HEADER = "x-casuro-relay";

/** The owner has not set this key yet (in Mates: Settings, Publish, then Secrets). */
export class KeyMissingError extends Error {
  constructor() {
    super("This key has not been set yet. Set it in Mates: Settings, Publish, then Secrets.");
    this.name = "KeyMissingError";
  }
}

/** Whether a key has a value, without saying anything about the value. */
export function hasKey(key: string | undefined): key is string {
  return typeof key === "string" && key.length > 0;
}

/** fetch for a request that carries `key`. Throws KeyMissingError when the key is not set. */
export async function keyFetch(key: string | undefined, input: string | URL, init?: RequestInit): Promise<Response> {
  if (!hasKey(key)) throw new KeyMissingError();
  if (key.startsWith(RELAY_PREFIX)) return viaCasuro(key.slice(RELAY_PREFIX.length), new Request(input, init));
  if (!key.startsWith(SEALED_PREFIX)) return fetch(input, init);
  const proxy = process.env.CASURO_KEY_PROXY;
  if (!proxy) throw new Error("This app's key proxy is not configured");
  return viaProxy(proxy, key.slice(SEALED_PREFIX.length), new Request(input, init));
}

/** keyFetch bound to one key, for an SDK's `fetch` option. */
export function keyFetcher(key: string | undefined): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    input instanceof Request ? keyFetch(key, input.url, { ...requestInit(input), ...init }) : keyFetch(key, input, init)) as typeof fetch;
}

function requestInit(r: Request): RequestInit {
  return { method: r.method, headers: r.headers, body: r.body, signal: r.signal, ...(r.body ? { duplex: "half" } : {}) } as RequestInit;
}

// Mates makes the request to the service, with the key in its header, and
// marks the service's own answer. Without the mark it refused, and says why.
async function viaCasuro(pass: string, req: Request): Promise<Response> {
  const base = platformEnv().CASURO_PLATFORM_URL;
  if (!base) throw new Error("Mates platform is not configured");
  const headers: [string, string][] = [];
  req.headers.forEach((value, name) => {
    headers.push([name, value]);
  });
  const res = await fetch(`${base.replace(/\/+$/, "")}/api/micro-apps/key.relay`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${pass}`,
      [RELAY_HEADER]: Buffer.from(JSON.stringify({ url: req.url, method: req.method, headers })).toString("base64url"),
      "content-type": "application/octet-stream",
    },
    body: req.body ? Buffer.from(await req.arrayBuffer()) : undefined,
    redirect: "manual",
    cache: "no-store",
    signal: req.signal,
  });
  if (!res.headers.has(RELAY_HEADER)) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(error ?? `Mates could not send the request (${res.status})`);
  }
  const answered = new Headers(res.headers);
  answered.delete(RELAY_HEADER);
  const noBody = req.method === "HEAD" || res.status === 204 || res.status === 205 || res.status === 304;
  return new Response(noBody ? null : res.body, { status: res.status, statusText: res.statusText, headers: answered });
}

// The proxy speaks plain HTTP on the private network and calls the service
// over HTTPS itself: the request names the service as http://host/path.
async function viaProxy(proxy: string, sealed: string, req: Request): Promise<Response> {
  const target = new URL(req.url);
  if (target.protocol !== "https:") throw new Error("Keys are only sent over HTTPS");
  const via = new URL(proxy);
  const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
  const headers: Record<string, string> = {};
  req.headers.forEach((value, name) => {
    headers[name] = value;
  });
  headers.host = target.host;
  headers["proxy-tokenizer"] = sealed;
  // Fly adds a signed header naming this app, which the proxy checks.
  headers["fly-src-optin"] = "*";
  if (body) headers["content-length"] = String(body.length);
  return await new Promise<Response>((resolve, reject) => {
    const out = request(
      {
        host: via.hostname,
        port: via.port || 80,
        method: req.method,
        path: `http://${target.host}${target.pathname}${target.search}`,
        headers,
        signal: req.signal,
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          for (const v of Array.isArray(value) ? value : [value]) responseHeaders.append(name, v);
        }
        const status = res.statusCode ?? 502;
        const noBody = req.method === "HEAD" || status === 204 || status === 304;
        resolve(
          new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
            status,
            statusText: res.statusMessage,
            headers: responseHeaders,
          }),
        );
      },
    );
    out.on("error", reject);
    out.end(body);
  });
}
