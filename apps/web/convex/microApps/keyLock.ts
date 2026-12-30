import { fromHex, sealedBox, toBase64 } from "../lib/sealedBox";
import { formatSlot, injectionProblem, KEY_SLOT, slotValue, type NeededSecret } from "./secrets";

// A published app's keys, locked.
// The app's machine never holds an owner's key: it holds a sealed
// copy that only Casuro's key proxy can open, Fly's Tokenizer
// (github.com/superfly/tokenizer), running privately in the same Fly
// organization. The sealed copy names the one host the key may go to, the
// header it goes in, and the one Fly app (and organization) allowed to use
// it, which Fly vouches for on every request (Fly-Src). Copied anywhere
// else, or sent anywhere else, it is useless.
//
// The starter's keyFetch sends a request whose key is sealed through the
// proxy, which opens it and sets the header. A key the app does not route
// (no host in casuro.json) is given to the machine as it is, and Secrets
// says so.

/** Marks a sealed value, so the starter's keyFetch knows to use the proxy. */
export const SEALED_PREFIX = "casuro-sealed:";
/** The proxy's address on the machine, for keyFetch. */
export const KEY_PROXY_VARIABLE = "CASURO_KEY_PROXY";

export type KeyProxyConfig = { url: string; sealKey: Uint8Array; org: string };

/** The key proxy's settings, or null when this deployment has none (keys then go to the machine as they are). */
export function keyProxyFromEnv(env: Record<string, string | undefined> = process.env): KeyProxyConfig | null {
  const url = env.MICRO_APPS_KEY_PROXY_URL?.trim();
  const sealKey = env.MICRO_APPS_KEY_PROXY_SEAL_KEY?.trim();
  const org = env.MICRO_APPS_KEY_PROXY_FLY_ORG?.trim();
  if (!url || !sealKey || !org) return null;
  if (!/^[0-9a-f]{64}$/i.test(sealKey)) throw new Error("MICRO_APPS_KEY_PROXY_SEAL_KEY must be 32 bytes, hex");
  if (!/^http:\/\/[a-z0-9.-]+(:\d+)?$/.test(url)) throw new Error("MICRO_APPS_KEY_PROXY_URL must be http://<host>[:port] on the private network");
  return { url, sealKey: fromHex(sealKey), org };
}

/**
 * The secret Tokenizer reads: inject `value` into `header` as `format`, for
 * `host`, from this Fly app only. A Basic slot is encoded here, so the
 * sealed token is the header's value as sent and the proxy only places it.
 */
export function tokenizerSecret(
  value: string,
  route: { host: string; header?: string; format?: string },
  machine: { flyApp: string; org: string },
) {
  const format = route.format ?? KEY_SLOT;
  const slot = formatSlot(format);
  if (!slot) throw new Error("the format must hold {key} or {key:basic} once");
  // Tokenizer formats with printf: a literal % in the format is doubled.
  const fmt = format.replace(/%/g, "%%").replace(slot, "%s");
  return {
    inject_processor: { token: slotValue(slot, value), dst: route.header ?? "Authorization", fmt },
    allowed_hosts: [route.host],
    fly_src_auth: { allowed_orgs: [machine.org], allowed_apps: [machine.flyApp] },
  };
}

/**
 * The live space as the machine gets it: each owner key the app routes
 * (casuro.json host) sealed for this machine's Fly app and that host, the
 * proxy's address added; everything else as it is. Without a key proxy,
 * the space unchanged.
 */
export function lockLiveSpace(
  space: Record<string, string>,
  needed: NeededSecret[],
  owner: Set<string>,
  flyApp: string,
  proxy: KeyProxyConfig | null,
): Record<string, string> {
  if (!proxy) return space;
  const out: Record<string, string> = { ...space };
  let sealedAny = false;
  for (const s of needed) {
    const value = space[s.name];
    if (!owner.has(s.name) || value === undefined || !s.host || injectionProblem(s)) continue;
    const secret = tokenizerSecret(value, { host: s.host, header: s.header, format: s.format }, { flyApp, org: proxy.org });
    out[s.name] = SEALED_PREFIX + toBase64(sealedBox(new TextEncoder().encode(JSON.stringify(secret)), proxy.sealKey));
    sealedAny = true;
  }
  if (sealedAny) out[KEY_PROXY_VARIABLE] = proxy.url;
  return out;
}

/** Which owner keys a published app holds unlocked: those it does not route through the proxy. */
export function unlockedLiveKeys(needed: NeededSecret[], owner: Set<string>, proxy: KeyProxyConfig | null): string[] {
  const routed = new Set(needed.filter((s) => s.host && !injectionProblem(s)).map((s) => s.name));
  return [...owner].filter((name) => !proxy || !routed.has(name)).sort();
}
