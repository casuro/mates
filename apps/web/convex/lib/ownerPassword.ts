import { sameSecret } from "./serverSecret";

// Passwords: how they are kept and checked. The setup step
// (scripts/self-host-setup.mjs) writes SERVER_PASSWORD and the one-time
// password the same way.

/** Characters a password needs at least. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 1000;
const ROUNDS = 600_000;

const HASH = /^pbkdf2-sha256:(\d+):([0-9a-f]+):([0-9a-f]{64})$/;

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

const derive = async (password: string, salt: Uint8Array<ArrayBuffer>, rounds: number) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, key, 256));
};

/** What is stored of a password. In an action: it takes a moment, and needs real chance. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256:${ROUNDS}:${hex(salt.buffer)}:${await derive(password, salt, ROUNDS)}`;
}

/** Whether `stored` is of this password. With nothing stored it takes as long, and it is not. */
export async function isPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [, rounds, salt, expected] = HASH.exec(stored ?? "") ?? ["", String(ROUNDS), "00".repeat(16), ""];
  if (password.length > PASSWORD_MAX) return false;
  const bytes = Uint8Array.from(salt.match(/../g)!, (pair) => parseInt(pair, 16));
  return sameSecret(await derive(password, bytes, Number(rounds)), expected || "none");
}

/** A hash the setup step stored under this name, or null. */
export function storedHash(name: "SERVER_PASSWORD_HASH" | "ONE_TIME_PASSWORD_HASH"): string | null {
  const stored = process.env[name] ?? "";
  return HASH.test(stored) ? stored : null;
}
