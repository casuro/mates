import { SITE } from "../about";

const PAGES = ["/", "/cloud", "/pricing", "/privacy", "/terms"];
export const GET = () => new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${PAGES.map((page) => `  <url><loc>${SITE}${page}</loc></url>`).join("\n")}
</urlset>
`);
