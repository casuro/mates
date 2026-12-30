// The tokens Convex takes as proof of who is asking (auth.config.ts): made
// here, with the key the setup step stored, and good for an hour.

/** Who signs the tokens. A name, not an address: the key each server made for itself is what tells servers apart. */
export const TOKEN_ISSUER = "https://sign-in.mates.invalid";
export const TOKEN_AUDIENCE = "convex";
export const TOKEN_SECONDS = 60 * 60;

/** The first admin, by the id the rest of the code knows people by. Every other person's is random (lib/signInAccounts.ts). */
export const OWNER_ID = "owner";

/** Somebody a token is for. */
export interface Person {
  id: string;
  firstName: string;
  lastName?: string;
  email: string;
}

/** The first admin of a server set up with SERVER_PASSWORD, as OWNER_NAME and OWNER_EMAIL say. The setup step wants the email, which they sign in with; the one made up here is for a server set up before it did. */
export function owner(): Person {
  const [firstName, ...rest] = (process.env.OWNER_NAME ?? "").trim().split(/\s+/);
  const base = process.env.NEXT_PUBLIC_BASE_APP_URL ?? "";
  const host = URL.canParse(base) ? new URL(base).hostname : "localhost";
  return {
    id: OWNER_ID,
    firstName: firstName || "Owner",
    lastName: rest.join(" ") || undefined,
    email: process.env.OWNER_EMAIL?.trim().toLowerCase() || `owner@${host}`,
  };
}

const base64url = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const part = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** A token for somebody. Their email is vouched for (lib/signInAccounts.ts addPerson). Convex hands claims it is given on by their own names, so the names here are UserIdentity's. `sid`: the row of the session it was made for, by which convex/team/server.ts `here` tells that it is over. */
export async function personToken(who: Person, sid: string, now = Date.now()): Promise<{ token: string; expiresAt: number }> {
  const { kid, ...jwk } = JSON.parse(process.env.SERVER_TOKEN_KEY ?? "{}") as JsonWebKey & { kid?: string };
  if (!kid) throw new Error("SERVER_TOKEN_KEY is not set: run the setup step");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const iat = Math.floor(now / 1000);
  const exp = iat + TOKEN_SECONDS;
  const text = `${part({ alg: "ES256", typ: "JWT", kid })}.${part({
    iss: TOKEN_ISSUER,
    aud: TOKEN_AUDIENCE,
    sub: who.id,
    sid,
    iat,
    exp,
    name: [who.firstName, who.lastName].filter(Boolean).join(" "),
    givenName: who.firstName,
    ...(who.lastName ? { familyName: who.lastName } : {}),
    email: who.email,
    emailVerified: true,
  })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(text));
  return { token: `${text}.${base64url(new Uint8Array(signature))}`, expiresAt: exp * 1000 };
}
