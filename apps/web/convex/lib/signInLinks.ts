import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { sameSecret } from "./serverSecret";

// The tokens of invitations and new-password links: the row's id, signed with
// the key this server made for itself. Nothing in the database opens a link,
// and an admin can copy the same one again.

export const LINK_MS = { invite: 14 * 24 * 60 * 60_000, password: 24 * 60 * 60_000 } as const;
export const LINK_PATH = { invite: "/join/", password: "/new-password/" } as const;

async function signature(id: string): Promise<string> {
  const secret = process.env.SERVER_TOKEN_KEY;
  if (!secret) throw new Error("SERVER_TOKEN_KEY is not set: run the setup step");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`links:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(id)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const linkToken = async (id: Id<"signInLinks">) => `${id}-${await signature(id)}`;

/** The link a token opens, or null when it is made up, used, taken back or too old. */
export async function linkOf(ctx: Pick<QueryCtx, "db">, token: string, purpose: Doc<"signInLinks">["purpose"]): Promise<Doc<"signInLinks"> | null> {
  const [, id, signed] = /^(.+)-([0-9a-f]{64})$/.exec(token) ?? [];
  if (!id || !sameSecret(signed, await signature(id))) return null;
  const link = await ctx.db.get(id as Id<"signInLinks">);
  return link && link.purpose === purpose && link.expiresAt > Date.now() ? link : null;
}
