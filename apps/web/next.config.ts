import { EDITION_REWRITES } from "./src/lib/edition-config";
import { storedPictures } from "./src/lib/picture-hosts";
import type { NextConfig } from "next";

/** What the console-dropping step reads of a webpack minimizer. */
type TerserLike = {
  constructor: { name: string };
  options?: { terserOptions?: { compress?: { drop_console?: boolean } } };
};

const nextConfig: NextConfig = {
  // `next dev` would write an AGENTS.md here; the repository has its own.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The checks on GitHub set this for their build: another of their jobs
  // checks the types at the same time (`next typegen && tsc6 --noEmit`, the
  // pass `next build` makes). Every other build checks them itself.
  typescript: { ignoreBuildErrors: process.env.TYPES_CHECKED_APART === "1" },
  // Turbopack is now default in Next.js 16
  turbopack: {
    root: __dirname,
  },
  // Other addresses this machine's dev server may be opened at (a phone on
  // the LAN or the tailnet): Next refuses its dev scripts to any origin but
  // localhost unless it is named. A comma-separated list of hosts, kept in
  // .env.local since it is each developer's own.
  allowedDevOrigins: (process.env.NEXT_ALLOWED_DEV_ORIGINS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean),
  // Hide the dev-mode Next.js indicator/error pill overlay (bottom corner).
  devIndicators: false,
  images: storedPictures(process.env.NEXT_PUBLIC_CONVEX_URL),
  webpack: (config, { dev, isServer }) => {
    // Remove console logs in production builds
    if (!dev && !isServer) {
      config.optimization.minimizer.forEach((minimizer: TerserLike) => {
        const compress = minimizer.options?.terserOptions?.compress;
        if (minimizer.constructor.name === "TerserPlugin" && compress) {
          compress.drop_console = true;
        }
      });
    }
    return config;
  },
  // What this edition proxies (src/lib/edition-config.ts).
  async rewrites() {
    return EDITION_REWRITES;
  },
  // Jobs and Applications were the built-in job board, retired for a job
  // board built as an app: their links land on Apps.
  async redirects() {
    return [
      { source: "/jobs", destination: "/apps", permanent: true },
      { source: "/jobs/:path*", destination: "/apps", permanent: true },
      { source: "/applications", destination: "/apps", permanent: true },
      { source: "/applications/:path*", destination: "/apps", permanent: true },
    ];
  },
  // No route may be read by another site's pages; one that may says so
  // itself (api/models, .well-known). The Mac and iPhone apps ask from their
  // own code, not from a page, so this is nothing to them.
  async headers() {
    const headers = [
      // Only the app itself may show its pages in a frame. This says nothing of the frames the app shows (a mate's app).
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "X-Content-Type-Options", value: "nosniff" },
    ];
    return [
      { source: "/(.*)", headers },
      {
        // An own server may run on plain http in a private network, and is
        // then never told to be asked over https. The names beside it are left alone.
        source: "/(.*)",
        has: [{ type: "header", key: "x-forwarded-proto", value: "https(,.*)?" }],
        headers: [{ key: "Strict-Transport-Security", value: "max-age=31536000" }],
      },
      // A shared lesson's or mate's address is what opens it: no page it leads to is told it, and no search engine keeps it.
      ...["/lesson/:token", "/api/lesson/:token", "/api/lesson/:token/picture", "/mate/:token", "/mate/:token/add", "/api/mate/:token/picture"].map((source) => ({
        source,
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      })),
      // A cited site's icon is that site's own file. One that is an SVG may
      // hold a script, which must not run at this address when it is opened
      // as a page. Said here: a route's own policy gives way to the one above.
      {
        source: "/api/favicon",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'" }],
      },
    ];
  },
};

export default nextConfig;
