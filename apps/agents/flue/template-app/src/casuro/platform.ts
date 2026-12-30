import "server-only";
import { platformEnv } from "./env";

// Calls to Mates' platform API with the app's own token. Server only: the
// token must never reach a browser.

export class CasuroPlatformError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "CasuroPlatformError";
  }
}

const MESSAGES: Record<number, string> = {
  402: "The AI allowance for this app is used up for now",
  429: "Too many requests to Mates; try again shortly",
};

async function call<T>(route: string, body: unknown): Promise<T> {
  const { CASURO_PLATFORM_URL: base, CASURO_APP_TOKEN: token } = platformEnv();
  if (!base || !token) throw new CasuroPlatformError("Mates platform is not configured", 500);
  const res = await fetch(`${base.replace(/\/+$/, "")}/api/micro-apps/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new CasuroPlatformError(MESSAGES[res.status] ?? `Mates ${route} failed (${res.status}) ${detail}`.trim(), res.status);
  }
  return (await res.json()) as T;
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export const ai = {
  // One completion, charged to the app's owner. `model` is optional; the
  // platform picks a good default.
  complete(input: { messages: ChatMessage[]; model?: string; maxTokens?: number }): Promise<{ text: string }> {
    return call<{ text: string }>("ai.complete", input);
  },
};
