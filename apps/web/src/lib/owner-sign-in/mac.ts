import { signedInLink } from "./iphone";

type Asked = { challenge: string; iphone: boolean; back: (code: string) => string };

/** What the Mac app or the iPhone app (`app=iphone`) opens /sign-in/mac with, or null when something is wrong with it. */
export function macAsks(params: { get(name: string): string | null }): Asked | null {
  const [challenge, state] = [params.get("challenge") ?? "", params.get("state") ?? ""];
  if (!/^[\w-]{43}$/.test(challenge) || !/^[\w-]{16,128}$/.test(state)) return null;
  const app = params.get("app");
  if (app !== null) {
    // A phone has no port: with one it is neither app's own query.
    return app === "iphone" && params.get("port") === null ? { challenge, iphone: true, back: (code) => signedInLink(code, state) } : null;
  }
  const port = Number(params.get("port"));
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  // Always this computer: the code goes nowhere else.
  return { challenge, iphone: false, back: (code) => `http://127.0.0.1:${port}/?${new URLSearchParams({ code, state })}` };
}
