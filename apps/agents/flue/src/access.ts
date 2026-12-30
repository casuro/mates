import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

// The one bearer token Casuro's servers present to this server
// (FLUE_ACCESS_TOKEN). Every route needs it except the open paths below:
// /health, and the chat webhooks under /channels, which check their own
// signatures. A server without the token refuses all the rest rather than
// running open: those routes start agent work that spends money and acts
// with people's logins. There is no development bypass; a local server sets
// a token of its own in .env (README.md).

const OPEN = (path: string) => path === "/health" || path.startsWith("/channels/");

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time: both sides are hashed to the same length before comparing. */
export function tokenMatches(provided: string, required: string): boolean {
  return timingSafeEqual(digest(provided), digest(required));
}

function bearerOf(header: string | undefined): string | null {
  const match = /^Bearer[ ]+(.+)$/i.exec(header?.trim() ?? "");
  return match ? match[1].trim() : null;
}

export function requireAccessToken(
  read: () => string | undefined = () => process.env.FLUE_ACCESS_TOKEN,
): MiddlewareHandler {
  let reported = false;
  const configured = () => {
    const token = read()?.trim();
    if (token) return token;
    if (!reported) {
      reported = true;
      console.error(
        "[access] FLUE_ACCESS_TOKEN is not set; every route but /health and /channels is refused until it is",
      );
    }
    return null;
  };
  // Said once at startup, not only at the first request.
  configured();

  return async (c, next) => {
    if (OPEN(c.req.path)) return next();
    const required = configured();
    if (!required) return c.json({ error: "not configured" }, 503);
    const provided = bearerOf(c.req.header("authorization"));
    if (provided === null || !tokenMatches(provided, required)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}
