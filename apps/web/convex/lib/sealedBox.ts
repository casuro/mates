import nacl from "tweetnacl";
import { blake2b } from "blakejs";

// libsodium's sealed box (crypto_box_seal): anyone with the public key can
// seal; only the private key opens. A fresh key pair per message, the nonce
// the blake2b of both public keys, the sender's public key in front. Used
// by the vault (./vault.ts) and for Fly's Tokenizer (microApps/keyLock.ts),
// which opens these with Go's nacl/box.OpenAnonymous.

// tweetnacl looks for a random source itself, which a Convex runtime may not
// expose the way it expects; Web Crypto is always there.
nacl.setPRNG((out, n) => {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  for (let i = 0; i < n; i++) out[i] = bytes[i];
});

function nonce(ephemeralPublic: Uint8Array, recipientPublic: Uint8Array): Uint8Array {
  const input = new Uint8Array(64);
  input.set(ephemeralPublic, 0);
  input.set(recipientPublic, 32);
  return blake2b(input, undefined, 24);
}

export function sealedBox(message: Uint8Array, recipientPublic: Uint8Array): Uint8Array {
  const ephemeral = nacl.box.keyPair();
  const boxed = nacl.box(message, nonce(ephemeral.publicKey, recipientPublic), recipientPublic, ephemeral.secretKey);
  const out = new Uint8Array(32 + boxed.length);
  out.set(ephemeral.publicKey, 0);
  out.set(boxed, 32);
  return out;
}

/** The message, or null when the box was not sealed for this key pair or was changed. */
export function openSealedBox(sealed: Uint8Array, recipient: { publicKey: Uint8Array; secretKey: Uint8Array }): Uint8Array | null {
  if (sealed.length < 32 + nacl.box.overheadLength) return null;
  const ephemeralPublic = sealed.subarray(0, 32);
  return nacl.box.open(sealed.subarray(32), nonce(ephemeralPublic, recipient.publicKey), ephemeralPublic, recipient.secretKey);
}

export function newKeyPair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  return nacl.box.keyPair();
}

export function keyPairFromSecret(secretKey: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  return nacl.box.keyPair.fromSecretKey(secretKey);
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
