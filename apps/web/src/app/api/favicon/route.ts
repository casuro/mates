import { faviconHost } from "@/lib/favicon-policy";

/*
  A cited site's favicon, fetched on the server so viewers' browsers only
  ever talk to Casuro, and cached for a week. The icon comes from DuckDuckGo's
  icon service, which only takes a host name; a site without an icon is a 404
  and the page shows the site's monogram instead.
*/
const WEEK = 7 * 24 * 60 * 60;
const MAX_BYTES = 200_000;

export async function GET(request: Request) {
  const host = faviconHost(new URL(request.url).searchParams.get("host"));
  if (!host) return new Response(null, { status: 400 });
  try {
    const res = await fetch(`https://icons.duckduckgo.com/ip3/${host}.ico`, { signal: AbortSignal.timeout(5000), redirect: "follow" });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return new Response(null, { status: 404, headers: { "Cache-Control": `public, max-age=${WEEK / 7}` } });
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_BYTES) return new Response(null, { status: 404 });
    // An icon can be an SVG with a script in it: next.config.ts has it run nothing for whoever opens its address.
    return new Response(body, { headers: { "Content-Type": type, "Cache-Control": `public, max-age=${WEEK}, s-maxage=${WEEK}, stale-while-revalidate=${WEEK}` } });
  } catch {
    return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=3600" } });
  }
}
