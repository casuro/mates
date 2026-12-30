/** Only to resolve against; no address is ever made from it. */
const HERE = "https://this-site.invalid";

/**
 * Where a sign-in was asked to go back to (`return_to`), when it is a page of this site; anything else is null.
 * Read as a browser reads it, which drops tabs and newlines and takes "\" for "/": "/<tab>/evil.com" is another site.
 */
export function returnTo(params: { get(name: string): string | null } | null | undefined): string | null {
  const asked = params?.get("return_to");
  if (!asked?.startsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(asked, HERE);
  } catch {
    return null;
  }
  const path = `${url.pathname}${url.search}${url.hash}`;
  // "/.//evil.com" stays on this site when it is read and is another one once its path stands alone.
  return url.origin === HERE && !path.startsWith("//") ? path : null;
}
