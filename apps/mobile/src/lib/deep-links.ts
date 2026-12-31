// The app's own links (app.json `scheme`) to the screen each opens. Pure;
// tests/mobile-connection.test.mjs.
//
//   mates://server?url=<https origin>   fills the address in; nothing is asked of it until the person presses
//   mates://mac?...                     the code a Mac shows (apps/web/src/lib/phone-link/protocol.ts)
//   mates://signed-in?...               a sign-in the sheet did not catch: worth nothing without what the phone kept

/** `path` as iOS gave it; another address is handed back as it is. */
export function screenFor(path: string): string {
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
