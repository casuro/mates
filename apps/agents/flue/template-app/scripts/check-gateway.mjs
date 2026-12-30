// Fails when src/proxy.ts no longer holds the gateway check. Every request
// reaches the app through Mates' gateway, which signs who the visitor is;
// proxy.ts refusing anything unsigned is what makes sign-in and access
// hold. It may be wrapped (Clerk's handling for the app's users is), never
// loosened or removed.
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** What is wrong with proxy.ts's gateway check, or null when it holds. */
export function gatewayProblem(text) {
  if (text === null) return "src/proxy.ts is missing: it holds the gateway check every request must pass";
  if (!/\bexport\s+(async\s+)?(function|const)\s+proxy\b/.test(text)) return "src/proxy.ts no longer exports proxy";
  if (!text.includes("verifyGatewayHeaders(")) return "src/proxy.ts no longer checks the gateway's signature (verifyGatewayHeaders)";
  if (!/status:\s*403/.test(text)) return "src/proxy.ts no longer refuses a request the gateway did not sign (403)";
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const file = "src/proxy.ts";
  const problem = gatewayProblem(existsSync(file) ? readFileSync(file, "utf8") : null);
  if (problem) {
    console.error(`${problem}. Put the starter's check back; wrap it if something must run around it, never loosen it.`);
    process.exit(1);
  }
}
