import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// This folder is the whole project. Without saying so, Next.js looks for a
// lockfile in parent folders and may treat one of them as the root, which
// moves server.js deeper inside .next/standalone.
const root = fileURLToPath(new URL(".", import.meta.url));

const nextConfig: NextConfig = {
  // The release image runs .next/standalone/server.js on Node, without node_modules.
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  poweredByHeader: false,
  // next/image fetches a picture in public/ from /_casuro/image, which reads
  // the file itself; Next.js's own optimizer asks this server for it in a
  // request the gateway check refuses (src/casuro/image.ts).
  images: { loader: "custom", loaderFile: "./src/casuro/image-loader.ts" },
  // The builder's preview is opened through Mates, not on localhost.
  devIndicators: false,
  // AGENTS.md is the builder's guide and is kept with the app: next dev would
  // write its own sections into it, a change nobody made.
  agentRules: false,
  experimental: { agentUpgrade: false, agentFeedback: false },
  // Set only where the types are checked by themselves in the same run
  // (scripts/check-build.mjs, and a release); any other build checks them.
  typescript: { ignoreBuildErrors: process.env.CASURO_TYPES_CHECKED === "1" },
};

export default nextConfig;
