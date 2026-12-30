import "server-only";
import { headers } from "next/headers";
import { gatewayEnv } from "./env";
import { trustedVisitor, type Visitor } from "./signature";

// The person using the app, as Casuro's gateway signed them in. The app never
// has a sign-in of its own.
export async function getVisitor(): Promise<Visitor | null> {
  // Trusts proxy.ts's verified header only with its proof; a request that
  // did not pass through proxy.ts (it always should) is no one.
  return trustedVisitor(await headers(), gatewayEnv());
}

export class VisitorRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisitorRequiredError";
  }
}

// For pages and server actions that need someone signed in, or an admin.
// Admins pass a member check too.
export async function requireVisitor(role?: "admin" | "member"): Promise<Visitor> {
  const visitor = await getVisitor();
  if (!visitor) throw new VisitorRequiredError("Sign in to use this app");
  if (role === "admin" && visitor.role !== "admin") throw new VisitorRequiredError("Only the app's admins can do this");
  return visitor;
}
