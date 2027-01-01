// The app's own links (app.json `scheme`) to the screen each opens. Pure;
// tests/mobile-connection.test.mjs.
//
//   mates://server?url=<https origin>   fills the address in; nothing is asked of it until the person presses
//   mates://mac?...                     the code a Mac shows (apps/web/src/lib/phone-link/protocol.ts)
//   mates://mate/<id>[?talk=1&key=...]  a mate's chat, from a widget; the key lets it start a call (src/widgets/links.ts)
//   mates://signed-in?...               a sign-in the sheet did not catch: worth nothing without what the phone kept

export type MateLink = { mateId: string; talk: boolean; key: string | null };

/** The mate a link opens, or null when it is no such link. Only an id: whether there is such a mate is for the screens to say. */
export function mateLink(path: string): MateLink | null {
  const link = /^(?!https?:)[a-z][a-z0-9+.-]*:\/\/mate\/([\w-]{1,64})\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(path.trim());
  if (!link) return null;
  const query = new URLSearchParams(link[2] ?? "");
  return { mateId: link[1], talk: query.get("talk") === "1", key: query.get("key") };
}

/** `path` as iOS gave it; another address is handed back as it is. */
export function screenFor(path: string): string {
  // Opened by the screens once they know the mate is there, and nothing when it is not (src/widgets/links.ts).
  if (/^(?!https?:)[a-z][a-z0-9+.-]*:\/\/mate(?:[/?#]|$)/i.test(path.trim())) return "/";
  const link = /^(?!https?:)[a-z][a-z0-9+.-]*:\/\/(server|mac|signed-in)\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(path.trim());
  if (!link) return path;
  const [, word, query = ""] = link;
  if (word.toLowerCase() === "mac") return `/connect-mac?invite=${encodeURIComponent(path.trim())}`;
  if (word.toLowerCase() === "server") {
    const url = new URLSearchParams(query).get("url") ?? "";
    return url && url.length < 300 ? `/use-server?url=${encodeURIComponent(url)}` : "/use-server";
  }
  return "/";
}
