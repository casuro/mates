"use node";

import { createPrivateKey, createSign } from "node:crypto";
import { v } from "convex/values";
import { internalAction } from "../_generated/server";

// The GitHub App's installation token for one repository:
// a JWT signed with the app's private key, as
// GitHub hands it out (PKCS#1 PEM, which node reads as it is), traded for a
// token that may write that one repository's contents for an hour. Node,
// for the key; microApps/github.ts calls it.

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** The app's JWT: issued a minute back for clock drift, good for nine more (GitHub allows ten). */
export function appJwt(appId: string, privateKeyPem: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: appId }));
  // A key pasted into an environment variable often has its newlines escaped.
  const key = createPrivateKey(privateKeyPem.replace(/\\n/g, "\n"));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(key);
  return `${header}.${payload}.${base64url(signature)}`;
}

export const installationToken = internalAction({
  args: { installationId: v.number(), repoId: v.number() },
  handler: async (_ctx, { installationId, repoId }): Promise<{ token: string; fullName?: string; htmlUrl?: string }> => {
    const appId = process.env.GITHUB_MATE_APP_ID?.trim();
    const privateKey = process.env.GITHUB_MATE_APP_PRIVATE_KEY?.trim();
    if (!appId || !privateKey) throw new Error("GitHub is not configured for this workspace");
    const response = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${appJwt(appId, privateKey)}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ repository_ids: [repoId], permissions: { contents: "write" } }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      token?: string;
      message?: string;
      repositories?: { id: number; full_name: string; html_url: string }[];
    };
    if (!response.ok || !body.token) throw new Error(`GitHub refused a token for the repository: ${body.message ?? `HTTP ${response.status}`}`);
    // The repository as it is named now, which the mirror follows by id.
    const repo = body.repositories?.find((r) => r.id === repoId);
    return { token: body.token, fullName: repo?.full_name, htmlUrl: repo?.html_url };
  },
});
