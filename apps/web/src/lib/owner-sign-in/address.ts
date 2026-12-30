import { isIP } from "node:net";

/** Something stands in front of the web app and adds the address it saw: over https there always is, since the app itself speaks only http. */
const behindProxy = () => (process.env.NEXT_PUBLIC_BASE_APP_URL ?? "").startsWith("https:");

/**
 * The address a sign-in comes from, for counting wrong passwords, or "" when
 * it is not known. It has to be one the caller cannot make up. A proxy in
 * front adds the address it saw to the end of x-forwarded-for, and what stands
 * before it anyone can write; without a proxy all of it is the caller's word.
 * Railway instead ends it with a proxy of its own, a different one each time,
 * and gives the caller in x-real-ip, where it overwrites what the caller sent.
 * Elsewhere x-real-ip may be the caller's own word, so it counts only there.
 */
export function callerAddress(headers: Headers, onRailway = Boolean(process.env.RAILWAY_ENVIRONMENT_ID), proxied = behindProxy()): string {
  const real = onRailway ? headers.get("x-real-ip") : null;
  return counted(real || (onRailway || proxied ? headers.get("x-forwarded-for")?.split(",").at(-1) : null) || "");
}

/** An address as it is counted, or "" for what is none: one home or server holds a whole /64 of IPv6, so that counts as one. */
function counted(said: string): string {
  // Some proxies add the port: 198.51.100.7:4711 or [2001:db8::1]:4711.
  const address = said.trim().replace(/^\[(.+)\](:\d+)?$/, "$1").replace(/^([\d.]+):\d+$/, "$1").replace(/%.*$/, "");
  if (isIP(address) !== 6) return isIP(address) ? address : "";
  // The URL parser writes an address one way, with no IPv4 at its end.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::").map((part) => (part ? part.split(":") : []));
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail] : head;
  if (groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff") {
    return groups.slice(6).flatMap((group) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255]).join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}
