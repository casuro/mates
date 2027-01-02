import type { MetadataRoute } from "next";

// What crawlers may read (served at /robots.txt): the changelog, what
// its pages are drawn with, and what somebody shared by link, or a link to one
// has no preview in a chat. Those tell search engines to leave them out
// (next.config.ts), which has to be read to be obeyed. Nothing else:
// referral links (/r) and the API are not for crawling, and the signed-in app
// has nothing to read.

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/changelog", "/_next/", "/lesson/", "/mate/", "/api/lesson/*/picture", "/api/mate/*/picture"], disallow: ["/"] }],
  };
}
