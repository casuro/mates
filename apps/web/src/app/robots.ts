import type { MetadataRoute } from "next";

// What crawlers may read (served at /robots.txt): the changelog, and what
// its pages are drawn with, or a link to it has no preview. Nothing else:
// share links (/r) and the API are not for crawling, and the signed-in app
// has nothing to read.

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/changelog", "/_next/"], disallow: ["/"] }],
  };
}
