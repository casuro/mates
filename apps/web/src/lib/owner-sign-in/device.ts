import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { secret } from "@/lib/mcp/tasks";
import { cookieRules } from "./cookie";

// Which account a browser signed in to before. It stays when the person signs
// out, and opens nothing: it only has the browser's own wrong passwords
// counted, so that nobody else's keep its person out (convex/ownerSession.ts
// TRIES). The mark is random, and signed together with the account's email.

export const DEVICE_COOKIE = "mates_device";
const YEAR = 60 * 60 * 24 * 365;

const signed = (mark: string, email: string) => createHmac("sha256", secret()).update(`mates-device\n${mark}\n${email.trim().toLowerCase()}`).digest("hex");

/** The mark of a browser that signed in to this account before, else null. */
export function knownDevice(req: NextRequest, email: string): string | null {
  const [, mark, signature] = /^([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(req.cookies.get(DEVICE_COOKIE)?.value ?? "") ?? [];
  if (!mark) return null;
  return timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(signed(mark, email), "hex")) ? mark : null;
}

/** Marks the browser of somebody who is signed in. One marked for them already stays as it is. */
export function rememberDevice(response: NextResponse, req: NextRequest, email: string): void {
  if (knownDevice(req, email)) return;
  const mark = randomBytes(16).toString("hex");
  response.cookies.set(DEVICE_COOKIE, `${mark}.${signed(mark, email)}`, { ...cookieRules(req), maxAge: YEAR });
}
