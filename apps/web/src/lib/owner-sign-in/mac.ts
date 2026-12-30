/** What the Mac app opens /sign-in/mac with, or null when something is wrong with it. */
export function macAsks(params: { get(name: string): string | null }): { challenge: string; back: (code: string) => string } | null {
  const [challenge, state] = [params.get("challenge") ?? "", params.get("state") ?? ""];
  const port = Number(params.get("port"));
  if (!/^[\w-]{43}$/.test(challenge) || !/^[\w-]{16,128}$/.test(state) || !Number.isInteger(port) || port < 1024 || port > 65535) return null;
  // Always this computer: the code goes nowhere else.
  return { challenge, back: (code) => `http://127.0.0.1:${port}/?${new URLSearchParams({ code, state })}` };
}
