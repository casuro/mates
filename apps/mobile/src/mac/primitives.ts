import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { Bytes, KeyPair, Primitives } from "../../../web/src/lib/phone-link/noise";

// The cryptography of the phone's end of the phone link
// (apps/web/src/lib/phone-link/README.md). Randomness is handed in: the
// phone's JavaScript has no crypto.getRandomValues, which @noble would look
// for by itself, so it is never asked to make a key of its own. Pure;
// tests/phone-on-mac-link.test.mjs.

/** `randomBytes`: the system's own, as expo-crypto gives them. */
export function primitives(randomBytes: (count: number) => Bytes): Primitives {
  return {
    keyPair: () => pairOf(randomBytes(32)),
    // Throws by itself when the result is all zeros.
    dh: (secret, publicKey) => x25519.getSharedSecret(secret, publicKey),
    sha256: (data) => sha256(data),
    hmac: (key, data) => hmac(sha256, key, data),
    seal: (key, nonce, ad, plain) => chacha20poly1305(key, nonce, ad).encrypt(plain),
    open: (key, nonce, ad, sealed) => chacha20poly1305(key, nonce, ad).decrypt(sealed),
  };
}

/** The curve's own beginning (RFC 7748). */
const BASE = Uint8Array.of(9, ...new Uint8Array(31));

/**
 * The pair a kept secret belongs to. The public one is worked out as any other X25519: @noble's `getPublicKey` gives the same, but
 * asks for randomness on the way, which throws on the phone.
 */
export function pairOf(secret: Bytes): KeyPair {
  if (secret.length !== 32) throw new Error("That is not a key.");
  return { secret, public: x25519.getSharedSecret(secret, BASE) };
}

export function toBase64Url(bytes: Bytes): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Bytes {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
}
