import type { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "./session";

/** How long a browser keeps its session, which goes on for as long as it is used. */
const MONTH = 60 * 60 * 24 * 30;

/** Out of reach of a page's code and of other sites, and only over https where the app has it. */
export const cookieRules = (req: NextRequest) => ({ httpOnly: true, sameSite: "lax", secure: (process.env.NEXT_PUBLIC_BASE_APP_URL ?? req.url).startsWith("https:"), path: "/" }) as const;

/** Puts a session in the answer, or with "" takes it out of the browser. */
export function setSession(response: NextResponse, req: NextRequest, session: string): void {
  response.cookies.set(SESSION_COOKIE, session, { ...cookieRules(req), maxAge: session ? MONTH : 0 });
}
