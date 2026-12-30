import { openSecret, sealShared, type LockLookup } from "./vault";

/**
 * Secrets at rest, for everything that is not an app's own (an app's go
 * through vault/keys.ts, one lock per app). Sealed with Casuro's shared
 * lock once the vault is set up (./vault.ts); before that,
 * and for anything stored earlier, the first format (./legacyKeycrypto.ts).
 *
 * Encrypting works anywhere, a mutation included. Decrypting a sealed
 * secret asks AWS KMS, so it only works in an action or HTTP action.
 */
export async function encryptSecret(plain: string): Promise<string> {
  return await sealShared(plain);
}

/** Opens what encryptSecret (or an app's lock, given `lookup`) sealed. Actions only. */
export async function decryptSecret(cipher: string, lookup?: LockLookup): Promise<string> {
  return await openSecret(cipher, lookup);
}
