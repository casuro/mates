/**
 * The vault's first format (lib/vault.ts reads it; nothing new is written
 * in it once the vault is set up). Symmetric encryption for secrets stored at rest in Convex.
 *
 * Uses AES-256-GCM via the Web Crypto API, which is available in Convex's
 * default (non-Node) runtime.
 *
 * The 256-bit key is derived from AI_KEY_ENC_SECRET (any length) via SHA-256.
 * Ciphertext is serialized as base64 of  [12-byte IV | ciphertext+tag].
 */

const IV_BYTES = 12; // GCM standard nonce length

function requireSecret(): string {
  const secret = process.env.AI_KEY_ENC_SECRET;
  if (!secret) {
    throw new Error("AI_KEY_ENC_SECRET is not configured");
  }
  return secret;
}

async function deriveKey(): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(requireSecret())
  );
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Encrypt a plaintext secret. Returns an opaque base64 string. */
export async function legacyEncrypt(plain: string): Promise<string> {
  const key = await deriveKey();
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(plain)
    )
  );
  const packed = new Uint8Array(iv.length + ciphertext.length);
  packed.set(iv, 0);
  packed.set(ciphertext, iv.length);
  return toBase64(packed);
}

/** Decrypt a string produced by legacyEncrypt (the old encryptSecret). */
export async function legacyDecrypt(cipher: string): Promise<string> {
  const key = await deriveKey();
  const packed = fromBase64(cipher);
  const iv = packed.slice(0, IV_BYTES);
  const ciphertext = packed.slice(IV_BYTES);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    ciphertext
  );
  return new TextDecoder().decode(plain);
}
