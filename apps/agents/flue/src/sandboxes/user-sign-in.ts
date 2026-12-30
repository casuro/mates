import type { Machine } from "./providers";
import { APP_DIR } from "./app-project";
import { PRODUCT_NAME } from "../instance";

// Sign-in for an app's own users, with Clerk.
// The builder only asks for it (add_user_sign_in); everything here is the
// same for every app and done by Casuro, never written by the builder:
// Clerk's package, its handling wrapped around the gateway check in
// proxy.ts (which stays first and unchanged), its provider in the layout,
// the sign-in and sign-up pages, and a set of temporary development keys
// from Clerk's CLI, with no Clerk account, that the owner claims later.
//
// The keys are read under plain names (CLERK_PUBLISHABLE_KEY, not
// NEXT_PUBLIC_...): a release builds with no variables, and Next.js bakes a
// NEXT_PUBLIC_ variable into the build, so the published app would have
// none. Without the keys the app still works: the provider and Clerk's
// handling stay off, and getUser() is null.

/** Clerk's packages, pinned so every app is set up the same way. */
export const CLERK_NEXTJS_VERSION = "7.15.3";
export const CLERK_CLI_VERSION = "4.4.0";

export const PUBLISHABLE_KEY = "CLERK_PUBLISHABLE_KEY";
export const SECRET_KEY = "CLERK_SECRET_KEY";

/** Who the sign-in is for: the people the app serves, or the people who run it. */
export const USER_KINDS = ["served", "team"] as const;
export type UserKind = (typeof USER_KINDS)[number];

/**
 * Why add_user_sign_in does nothing, or null when it goes ahead. The people
 * who run an app sign in through Casuro; accounts of the app's own are for
 * the people it serves, or for a team whose owner asked for them.
 */
export function userSignInRefusal(kind: UserKind, ownerAskedForIt: boolean): string | null {
  if (kind === "served" || ownerAskedForIt) return null;
  return `Nothing was changed. The people who run the app sign in through ${PRODUCT_NAME}, with nothing to set up: guard their pages and actions with requireVisitor() or requireVisitor("admin") from "@/casuro", and on a public app give them a "Sign in" link to signInUrl("/admin") from "@/casuro/sign-in". The owner chooses who they are in ${PRODUCT_NAME} (Publish, then Access). Call this again with owner_asked_for_it only if the owner named a sign-in provider or said the app will leave ${PRODUCT_NAME}.`;
}

/** The starter's gateway check, as its proxy.ts declares it. */
const GATEWAY_LINE = "export function proxy(request: NextRequest) {";

/** proxy.ts with Clerk's handling around the gateway check, or null when it is not the starter's. */
export function wireProxy(text: string): string | null {
  if (text.includes("@clerk/nextjs")) return text;
  if (!text.includes(GATEWAY_LINE) || !text.includes("verifyGatewayHeaders(")) return null;
  if (!text.includes("appOrigin()")) return null;
  const imports = text.replace(
    'import { NextResponse, type NextRequest } from "next/server";',
    'import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";\nimport { clerkMiddleware } from "@clerk/nextjs/server";',
  );
  if (imports === text) return null;
  return (
    imports.replace(GATEWAY_LINE, "function gateway(request: NextRequest) {") +
    `
// The app's users sign in with Clerk (${PRODUCT_NAME} set this up: add_user_sign_in).
// The gateway check above still decides every request; Clerk only says who
// the user is. Off while Clerk's keys are not set, so the app still works.
const withUsers = clerkMiddleware(
  (_auth, request) => gateway(request),
  () => ({ publishableKey: process.env.${PUBLISHABLE_KEY}, signInUrl: "/sign-in", signUpUrl: "/sign-up" }),
);

// Clerk builds its redirects (the sign-in page, its handshake) from the
// forwarded host, which the host's proxy set to the machine's own address,
// one the visitor cannot reach. It is given the app's address instead.
function atAppAddress(request: NextRequest): NextRequest {
  const origin = appOrigin();
  if (!origin) return request;
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-host", origin.host);
  headers.set("x-forwarded-proto", origin.protocol.replace(/:$/, ""));
  return new NextRequest(request, { headers });
}

export function proxy(request: NextRequest, event: NextFetchEvent) {
  return process.env.${PUBLISHABLE_KEY} ? withUsers(atAppAddress(request), event) : gateway(request);
}
`
  );
}

/** Where a JSX tag that opens at `from` ends: past a ">" inside its {...}. */
function tagEnd(text: string, from: number): number {
  for (let i = from, depth = 0; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") depth--;
    else if (text[i] === ">" && depth === 0) return i + 1;
  }
  return -1;
}

/** The root layout with the users' provider inside its <body>, where Clerk wants it, or null when it has none. */
export function wireLayout(text: string): string | null {
  if (text.includes("UsersProvider")) return text;
  const body = text.search(/<body[\s>]/);
  const open = body < 0 ? -1 : tagEnd(text, body);
  const close = text.lastIndexOf("</body>");
  if (open < 0 || close < open) return null;
  const wrapped = `${text.slice(0, open)}<UsersProvider>${text.slice(open, close)}</UsersProvider>${text.slice(close)}`;
  // After the last import, so the file's own order is kept.
  const imports = [...wrapped.matchAll(/^import [^;]+;$/gm)];
  const last = imports.at(-1);
  const at = last ? last.index + last[0].length : 0;
  return `${wrapped.slice(0, at)}\nimport { UsersProvider } from "@/casuro/users";${wrapped.slice(at)}`;
}

/** The library's users file: who the user is, and the provider the layout wraps the page in. */
export const USERS_FILE = `import "server-only";
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { auth, currentUser } from "@clerk/nextjs/server";

// The app's own users (customers, candidates...), who sign in with Clerk.
// ${PRODUCT_NAME} set this up (add_user_sign_in); the app's admins and members still
// sign in through ${PRODUCT_NAME} (getVisitor()). Leaving ${PRODUCT_NAME}: this file and
// proxy.ts are ordinary Clerk code and keep working with Clerk's keys.

export type User = { id: string; email: string | null; name: string | null };

/** Whether users can sign in here: Clerk's keys are set for this space. */
export function userSignInReady(): boolean {
  return Boolean(process.env.${PUBLISHABLE_KEY});
}

/** The signed-in user, or null (no one signed in, or sign-in not set up yet). */
export async function getUser(): Promise<User | null> {
  if (!userSignInReady()) return null;
  const { userId } = await auth();
  if (!userId) return null;
  const user = await currentUser();
  if (!user) return null;
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username || null;
  return { id: user.id, email: user.primaryEmailAddress?.emailAddress ?? null, name };
}

/** Wraps the page in Clerk's provider when its keys are set (the root layout uses it). */
export function UsersProvider({ children }: { children: ReactNode }) {
  const publishableKey = process.env.${PUBLISHABLE_KEY};
  if (!publishableKey) return children;
  return (
    <ClerkProvider publishableKey={publishableKey} signInUrl="/sign-in" signUpUrl="/sign-up">
      {children}
    </ClerkProvider>
  );
}
`;

const authPage = (component: "SignIn" | "SignUp") => `import { ${component} } from "@clerk/nextjs";
import { Suspense } from "react";

export default function ${component}Page() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <Suspense>
        <${component} />
      </Suspense>
    </div>
  );
}
`;

/** The pages Clerk's components sign in and sign up on. */
export const AUTH_PAGES: { path: string; data: string }[] = [
  { path: "src/app/sign-in/[[...sign-in]]/page.tsx", data: authPage("SignIn") },
  { path: "src/app/sign-up/[[...sign-up]]/page.tsx", data: authPage("SignUp") },
];

/** The two keys Clerk's CLI wrote to .env.local, under whatever names it used. */
export function keysFromEnv(text: string): { publishableKey: string; secretKey: string } | null {
  const value = (name: string) => new RegExp(`^\\s*${name}\\s*=\\s*"?([^"\\n]+)"?\\s*$`, "m").exec(text)?.[1]?.trim() ?? null;
  const publishableKey = value("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY") ?? value(PUBLISHABLE_KEY);
  const secretKey = value(SECRET_KEY);
  if (!publishableKey?.startsWith("pk_") || !secretKey?.startsWith("sk_")) return null;
  return { publishableKey, secretKey };
}

/** The claim token in Clerk's keyless file, or null. */
export function claimTokenFrom(text: string | null): string | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { claimToken?: unknown };
    return typeof parsed.claimToken === "string" && parsed.claimToken ? parsed.claimToken : null;
  } catch {
    return null;
  }
}

type Run = (command: string, options?: { timeoutMs?: number }) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

export type UserSignInSetup =
  | { state: "already" }
  | { state: "added"; publishableKey: string; secretKey: string; claimToken: string | null };

/**
 * Sets Clerk up in the app, once: a second call changes nothing. Throws
 * with what went wrong, for the builder to report, when a step fails.
 */
export async function addUserSignIn(sandbox: Machine, run: Run): Promise<UserSignInSetup> {
  const read = (path: string) => sandbox.files.read(`${APP_DIR}/${path}`).catch(() => null);
  const pkg = await read("package.json");
  if (pkg?.includes('"@clerk/nextjs"') && (await read("src/casuro/users.tsx"))) return { state: "already" };

  const proxy = wireProxy((await read("src/proxy.ts")) ?? "");
  if (!proxy) throw new Error("src/proxy.ts is not the starter's gateway check any more; it must be put back first");
  const layoutText = await read("src/app/layout.tsx");
  const layout = layoutText ? wireLayout(layoutText) : null;
  if (!layout) throw new Error("src/app/layout.tsx has no <body> to wrap");

  const install = await run(`bun add --ignore-scripts @clerk/nextjs@${CLERK_NEXTJS_VERSION}`, { timeoutMs: 240_000 });
  if (install.exitCode !== 0) throw new Error(`Clerk could not be installed:\n${(install.stderr || install.stdout).slice(-1200)}`);

  await sandbox.files.write(`${APP_DIR}/src/casuro/users.tsx`, USERS_FILE);
  await sandbox.files.write(`${APP_DIR}/src/proxy.ts`, proxy);
  await sandbox.files.write(`${APP_DIR}/src/app/layout.tsx`, layout);
  for (const page of AUTH_PAGES) await sandbox.files.write(`${APP_DIR}/${page.path}`, page.data);

  // Temporary development keys, with no Clerk account: the CLI sees the
  // wiring above, leaves it alone, and writes the keys and a claim token.
  const init = await run(
    `CI= bunx clerk@${CLERK_CLI_VERSION} init --accountless --framework next --pm bun --no-skills -y < /dev/null`,
    { timeoutMs: 240_000 },
  );
  const keys = keysFromEnv((await read(".env.local")) ?? "");
  if (init.exitCode !== 0 || !keys) {
    throw new Error(`Clerk's development keys could not be made:\n${(init.stderr || init.stdout).slice(-1200)}`);
  }
  return { state: "added", ...keys, claimToken: claimTokenFrom(await read(".clerk/keyless.json")) };
}
