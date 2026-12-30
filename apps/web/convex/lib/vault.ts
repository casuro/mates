import { KmsError, kmsFromEnv, kmsUnwrap, kmsWrap, type KmsConfig } from "./kms";
import { legacyDecrypt, legacyEncrypt } from "./legacyKeycrypto";
import { fromBase64, fromHex, keyPairFromSecret, newKeyPair, openSealedBox, sealedBox, toBase64, toHex } from "./sealedBox";

// The vault: how Casuro keeps secrets at rest.
//
// A secret is sealed (./sealedBox.ts) to a lock's public key, which needs
// nothing but that public key, so a mutation can seal. Each app has its own
// lock (vaultKeys rows); everything else uses Casuro's shared lock (the
// VAULT_GLOBAL_KEY setting). The locks form a chain:
//
//   AWS KMS master key  wraps  the shared lock  wraps  each app's lock
//
// The shared lock's private key is stored only wrapped by the master key,
// an AWS KMS key whose private half never leaves AWS; an app lock's private
// key is sealed to the shared lock, which a mutation can do (Convex lets
// mutations seal with tweetnacl, not run RSA). To open anything, an action
// asks KMS to unwrap the shared lock, once. So the database and Convex's
// settings together still open nothing without AWS, every unwrap is in
// AWS's log, deleting an app's lock makes its secrets unreadable for good,
// and a new master key re-wraps only the shared lock.
//
// A sealed secret reads `v2.<lock>.<sealed box, base64>`, the lock being
// `g-<id>` (Casuro's) or `a-<vaultKeys id>` (an app's). Anything else is the
// first format (./legacyKeycrypto.ts), still opened, and re-sealed by
// vault/jobs.ts.

const PREFIX = "v2.";

export type Lock = { ref: string; publicKey: string };
/** A stored lock: its private key wrapped by KMS (`wrappedBy` a KMS key id) or by a shared lock (`g-<id>`). */
export type WrappedLock = { wrapped: string; wrappedBy: string; publicKey?: string };
type GlobalLock = { id: string; publicKey: string; wrapped: string; kmsKeyId: string };

export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultError";
  }
}

function parseGlobal(text: string | undefined): GlobalLock | null {
  if (!text?.trim()) return null;
  const v = JSON.parse(text) as Partial<GlobalLock>;
  if (!v.id || !v.publicKey || !v.wrapped || !v.kmsKeyId) throw new VaultError("VAULT_GLOBAL_KEY is incomplete");
  return v as GlobalLock;
}

/** Casuro's shared lock, when the vault is set up. */
export function globalLock(env: Record<string, string | undefined> = process.env): GlobalLock | null {
  return parseGlobal(env.VAULT_GLOBAL_KEY);
}

/** Shared locks replaced by a newer one, still opened until vault/jobs.ts re-seals what they hold. */
export function retiredGlobalLocks(env: Record<string, string | undefined> = process.env): GlobalLock[] {
  const text = env.VAULT_RETIRED_GLOBAL_KEYS?.trim();
  return text ? (JSON.parse(text) as GlobalLock[]) : [];
}

/** Whether new secrets are sealed (the vault is set up) or written in the first format. */
export function vaultEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return kmsFromEnv(env) !== null && globalLock(env) !== null;
}

export function sealTo(lock: Lock, plain: string): string {
  return `${PREFIX}${lock.ref}.${toBase64(sealedBox(new TextEncoder().encode(plain), fromHex(lock.publicKey)))}`;
}

/** Seals with Casuro's shared lock, or in the first format when the vault is not set up. */
export async function sealShared(plain: string): Promise<string> {
  const g = globalLock();
  if (!g || !kmsFromEnv()) return await legacyEncrypt(plain);
  return sealTo({ ref: `g-${g.id}`, publicKey: g.publicKey }, plain);
}

/** A new shared lock: its private key wrapped by the KMS master key. Actions only (RSA needs randomness mutations lack). */
export async function newSharedLock(kms: Pick<KmsConfig, "keyId" | "publicKey">): Promise<{ publicKey: string; wrapped: string; kmsKeyId: string }> {
  const pair = newKeyPair();
  const wrapped = await kmsWrap(kms.publicKey, pair.secretKey);
  pair.secretKey.fill(0);
  return { publicKey: toHex(pair.publicKey), wrapped: toBase64(wrapped), kmsKeyId: kms.keyId };
}

/** A new app lock: its private key sealed to the shared lock. Works in a mutation. */
export function newAppLock(shared: { id: string; publicKey: string }): { publicKey: string; wrapped: string; wrappedBy: string } {
  const pair = newKeyPair();
  const wrapped = sealedBox(pair.secretKey, fromHex(shared.publicKey));
  pair.secretKey.fill(0);
  return { publicKey: toHex(pair.publicKey), wrapped: toBase64(wrapped), wrappedBy: `g-${shared.id}` };
}

/** A shared lock (current or retired) by id, as a stored lock. */
function sharedLockById(id: string): WrappedLock | null {
  const g = [globalLock(), ...retiredGlobalLocks()].find((l) => l?.id === id) ?? null;
  return g ? { wrapped: g.wrapped, wrappedBy: g.kmsKeyId, publicKey: g.publicKey } : null;
}

export type ParsedCipher =
  | { kind: "legacy" }
  | { kind: "global"; id: string; box: string }
  | { kind: "app"; keyId: string; box: string };

export function parseCipher(cipher: string): ParsedCipher {
  if (!cipher.startsWith(PREFIX)) return { kind: "legacy" };
  const rest = cipher.slice(PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot < 0) throw new VaultError("A sealed secret is malformed");
  const ref = rest.slice(0, dot);
  const box = rest.slice(dot + 1);
  if (ref.startsWith("g-")) return { kind: "global", id: ref.slice(2), box };
  if (ref.startsWith("a-")) return { kind: "app", keyId: ref.slice(2), box };
  throw new VaultError("A sealed secret names an unknown lock");
}

// Unwrapped locks, briefly, so one action opening an app's dozen secrets
// asks KMS once. Keyed by the wrapped bytes, so a re-wrapped or replaced
// lock is never served from here.
const CACHE_MS = 5 * 60 * 1000;
const unwrapped = new Map<string, { pair: { publicKey: Uint8Array; secretKey: Uint8Array }; until: number }>();

export async function unwrapLock(lock: WrappedLock): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array }> {
  const hit = unwrapped.get(lock.wrapped);
  if (hit && hit.until > Date.now()) return hit.pair;
  let secret: Uint8Array;
  if (lock.wrappedBy.startsWith("g-")) {
    // An app lock: opened with the shared lock that sealed it.
    const shared = sharedLockById(lock.wrappedBy.slice(2));
    if (!shared) throw new VaultError("The shared lock that holds this app's lock no longer exists");
    const opened = openSealedBox(fromBase64(lock.wrapped), await unwrapLock(shared));
    if (!opened) throw new VaultError("An app's lock could not be opened");
    secret = opened;
  } else {
    const kms = kmsFromEnv();
    if (!kms) throw new VaultError("The vault's KMS settings are missing, so this secret cannot be opened");
    try {
      secret = await kmsUnwrap(kms, lock.wrappedBy, fromBase64(lock.wrapped));
    } catch (error) {
      if (error instanceof KmsError) throw new VaultError(error.message);
      throw error;
    }
  }
  const pair = keyPairFromSecret(secret);
  if (lock.publicKey && toHex(pair.publicKey) !== lock.publicKey) throw new VaultError("A lock does not match its public key");
  unwrapped.set(lock.wrapped, { pair, until: Date.now() + CACHE_MS });
  return pair;
}

/** Forgets every unwrapped lock (tests; and after rotating). */
export function forgetUnwrappedLocks(): void {
  for (const { pair } of unwrapped.values()) pair.secretKey.fill(0);
  unwrapped.clear();
}

/** How an action finds an app's lock: a vaultKeys row by id, or null when it is gone. */
export type LockLookup = (keyId: string) => Promise<WrappedLock | null>;

/**
 * Opens a secret in any format. Only in an action or HTTP action: a sealed
 * one needs KMS. An app's secret needs `lookup` (vault/keys.ts appLock).
 */
export async function openSecret(cipher: string, lookup?: LockLookup): Promise<string> {
  const parsed = parseCipher(cipher);
  if (parsed.kind === "legacy") return await legacyDecrypt(cipher);
  let lock: WrappedLock | null;
  if (parsed.kind === "global") {
    lock = sharedLockById(parsed.id);
  } else {
    if (!lookup) throw new VaultError("An app's secret was opened without a way to find its lock");
    lock = await lookup(parsed.keyId);
  }
  // A deleted app's lock is gone with it: what it sealed is gone too.
  if (!lock) throw new VaultError("This secret's lock no longer exists");
  const plain = openSealedBox(fromBase64(parsed.box), await unwrapLock(lock));
  if (!plain) throw new VaultError("A sealed secret could not be opened");
  return new TextDecoder().decode(plain);
}
