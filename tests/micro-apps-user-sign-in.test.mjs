import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  AUTH_PAGES,
  USERS_FILE,
  claimTokenFrom,
  keysFromEnv,
  userSignInRefusal,
  wireLayout,
  wireProxy,
} from "../apps/agents/flue/src/sandboxes/user-sign-in.ts";
import { gatewayProblem } from "../apps/agents/flue/template-app/scripts/check-gateway.mjs";

// Sign-in for an app's own users: what Casuro
// writes into an app when the builder calls add_user_sign_in. The steps that
// need a sandbox (npm, Clerk's CLI) were run end to end on a copy of the
// starter; these hold the parts that decide whether the gateway still holds.

const STARTER = "../apps/agents/flue/template-app";
const starterProxy = readFileSync(new URL(`${STARTER}/src/proxy.ts`, import.meta.url), "utf8");
const starterLayout = readFileSync(new URL(`${STARTER}/src/app/layout.tsx`, import.meta.url), "utf8");

test("proxy.ts: Clerk wraps the gateway check, which still decides every request", () => {
  const wired = wireProxy(starterProxy);
  expect(wired).not.toBeNull();
  // The starter's check is all still there, now under its own name.
  expect(wired).toContain("function gateway(request: NextRequest) {");
  expect(wired).toContain("verifyGatewayHeaders(");
  expect(wired).toContain('new NextResponse("Forbidden", { status: 403 })');
  // Clerk's handling answers with the gateway's verdict, and is off without its key.
  expect(wired).toContain("clerkMiddleware(\n  (_auth, request) => gateway(request)");
  expect(wired).toContain("process.env.CLERK_PUBLISHABLE_KEY ? withUsers(atAppAddress(request), event) : gateway(request)");
  // Clerk builds its redirects from the forwarded host: it is given the
  // app's address, not the machine's (E2B's or Fly's), which visitors cannot reach.
  expect(wired).toContain('headers.set("x-forwarded-host", origin.host);');
  expect(wired).toContain("return new NextRequest(request, { headers });");
  expect(wired).toContain('import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";');
  expect(wired).not.toContain("NEXT_PUBLIC_CLERK");
  // The starter's guard passes on it, and twice changes nothing.
  expect(gatewayProblem(wired)).toBeNull();
  expect(wireProxy(wired)).toBe(wired);
  // A proxy that is not the starter's is not touched.
  expect(wireProxy("export function proxy() { return NextResponse.next(); }")).toBeNull();
});

test("the layout: the page is wrapped in the users' provider, imports kept in order", () => {
  const wired = wireLayout(starterLayout);
  expect(wired).toContain('import { UsersProvider } from "@/casuro/users";');
  expect(wired.indexOf('import "./globals.css";')).toBeLessThan(wired.indexOf("UsersProvider"));
  expect(wired).toMatch(/<body><UsersProvider>[\s\S]*<\/UsersProvider><\/body>/);
  expect(wireLayout("<html><body className={(() => a > b)() ? x : y}>{children}</body></html>")).toContain("? x : y}><UsersProvider>{children}</UsersProvider></body>");
  expect(wireLayout(wired)).toBe(wired);
  expect(wireLayout("export default function L() { return null; }")).toBeNull();
});

test("the users file reads plain names, so a release's build cannot bake them in empty", () => {
  expect(USERS_FILE).toContain("process.env.CLERK_PUBLISHABLE_KEY");
  expect(USERS_FILE).not.toContain("NEXT_PUBLIC_");
  expect(USERS_FILE).toContain('import "server-only";');
  expect(AUTH_PAGES.map((p) => p.path)).toEqual(["src/app/sign-in/[[...sign-in]]/page.tsx", "src/app/sign-up/[[...sign-up]]/page.tsx"]);
});

test("Clerk CLI's output: the two keys under either name, and the claim token", () => {
  const env = "# Clerk\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_abc$\nCLERK_SECRET_KEY=sk_test_xyz\n";
  expect(keysFromEnv(env)).toEqual({ publishableKey: "pk_test_abc$", secretKey: "sk_test_xyz" });
  expect(keysFromEnv('CLERK_PUBLISHABLE_KEY="pk_test_q"\nCLERK_SECRET_KEY="sk_test_r"')).toEqual({ publishableKey: "pk_test_q", secretKey: "sk_test_r" });
  expect(keysFromEnv("CLERK_SECRET_KEY=sk_test_xyz")).toBeNull();
  expect(keysFromEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=nope\nCLERK_SECRET_KEY=sk_test_x")).toBeNull();
  expect(claimTokenFrom('{"claimToken":"tok","createdAt":"x"}')).toBe("tok");
  expect(claimTokenFrom("not json")).toBeNull();
  expect(claimTokenFrom(null)).toBeNull();
});

test("the starter's gateway guard: fails when the check is loosened or gone", () => {
  expect(gatewayProblem(starterProxy)).toBeNull();
  expect(gatewayProblem(null)).toContain("missing");
  expect(gatewayProblem(starterProxy.replace("verifyGatewayHeaders(", "noCheck("))).toContain("signature");
  expect(gatewayProblem(starterProxy.replace("status: 403", "status: 200"))).toContain("403");
  expect(gatewayProblem(starterProxy.replace("export function proxy", "function proxy"))).toContain("exports proxy");
});

test("which sign-in: the team stays on Mates', the people the app serves get accounts", () => {
  expect(userSignInRefusal("served", false)).toBeNull();
  // The team is sent to Casuro's sign-in, and nothing is set up.
  const refusal = userSignInRefusal("team", false);
  expect(refusal).toContain("Nothing was changed");
  expect(refusal).toContain('requireVisitor("admin")');
  // Unless the owner asked for a provider, or the app is leaving Casuro.
  expect(userSignInRefusal("team", true)).toBeNull();
});
