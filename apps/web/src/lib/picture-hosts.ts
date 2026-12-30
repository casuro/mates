import type { NextConfig } from "next";

/**
 * Where next/image may fetch pictures from (next.config.ts): Convex's file
 * storage, on Convex's own cloud and at the address this copy is set to.
 * An address on plain http is a copy on one machine, whose Convex answers
 * from a private address; Next refuses those unless told.
 */
export function storedPictures(convexUrl: string | undefined): NonNullable<NextConfig["images"]> {
  const pathname = "/api/storage/**";
  const cloud = { protocol: "https" as const, hostname: "**.convex.cloud", pathname };
  if (!convexUrl || !URL.canParse(convexUrl)) return { remotePatterns: [cloud] };
  const { protocol, hostname, port } = new URL(convexUrl);
  if (hostname.endsWith(".convex.cloud")) return { remotePatterns: [cloud] };
  const http = protocol === "http:";
  return {
    remotePatterns: [cloud, { protocol: http ? "http" : "https", hostname, port, pathname }],
    ...(http ? { dangerouslyAllowLocalIP: true } : {}),
  };
}
