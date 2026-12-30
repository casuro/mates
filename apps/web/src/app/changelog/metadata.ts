import type { Metadata } from "next";
import { SITE_NAME } from "@/lib/site";

/** What a link to a page of the changelog says of it. Its picture is the opengraph-image.tsx beside the page. `url`: the page on the site of whoever releases the app, which search engines list rather than the copy on someone's own server. */
export function changelogMetadata({ title, description, url }: { title: string; description: string; url: string }): Metadata {
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: SITE_NAME, type: "article" },
    twitter: { card: "summary_large_image", title, description },
  };
}
