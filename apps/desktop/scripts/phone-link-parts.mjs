// What electron/phone-link needs from npm and from the web app, bundled into one file, electron/phone-link/parts.cjs, since the packaged app
// carries no node_modules. What the Mac and the iPhone say to each other comes from the folder both apps share, so the two ends cannot drift
// apart. The cipher is not node:crypto's: Electron's may lack it.

import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";

export { WebSocketServer } from "ws";
export { answerHandshake } from "../../web/src/lib/phone-link/noise";
export * from "../../web/src/lib/phone-link/protocol";

/** `Primitives` of noise.ts. */
export const primitives = {
  keyPair() { const secret = x25519.utils.randomSecretKey(); return { secret, public: x25519.getPublicKey(secret) }; },
  dh: (secret, publicKey) => x25519.getSharedSecret(secret, publicKey),
  sha256: (data) => sha256(data),
  hmac: (key, data) => hmac(sha256, key, data),
  seal: (key, nonce, ad, plain) => chacha20poly1305(key, nonce, ad).encrypt(plain),
  open: (key, nonce, ad, sealed) => chacha20poly1305(key, nonce, ad).decrypt(sealed),
};
