/*
  Which favicon to show for a cited page: the icon of its host, fetched by the
  app's own /api/favicon so viewers' browsers never tell a third party which
  pages they read. Only a plain public host name is accepted, never a URL, so
  the endpoint cannot be pointed anywhere else. And only the site itself is
  asked about, not the names under it: an icon is fetched as a reply is read,
  and whoever a link names would learn what was written before its dot.
*/
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** "docs.example.com" is example.com, "news.example.co.uk" is example.co.uk. */
function siteOf(host: string): string {
  const labels = host.split(".");
  return labels.slice(/^(?:co|com|net|org|gov|ac|edu|gob|or|ne)\.[a-z]{2}$/.test(labels.slice(-2).join(".")) ? -3 : -2).join(".");
}

export function faviconHost(input: string | null | undefined): string | null {
  const host = (input ?? "").trim().toLowerCase().replace(/^www\./, "");
  return HOST.test(host) ? siteOf(host) : null;
}

/* The app's address for a page's favicon. */
export function faviconSrc(url: string): string | null {
  try {
    const host = faviconHost(new URL(url).hostname);
    return host ? `/api/favicon?host=${encodeURIComponent(host)}` : null;
  } catch {
    return null;
  }
}
