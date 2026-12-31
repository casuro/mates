// Noise_IK_25519_ChaChaPoly_SHA256 (https://noiseprotocol.org/noise.html, revision 34). The phone, which begins, knows the Mac's public key.
// The cryptography itself is handed in: node:crypto on the Mac, @noble on the phone. Pure; tests/phone-link-noise.test.mjs.
//
//   -> e, es, s, ss   then payload
//   <- e, ee, se      then payload

export type Bytes = Uint8Array;
export type KeyPair = { secret: Bytes; public: Bytes };
export type Primitives = {
  /** A new X25519 key pair, from the system's own randomness. */
  keyPair(): KeyPair;
  /** X25519. Throws when the result is all zeros. */
  dh(secret: Bytes, publicKey: Bytes): Bytes;
  sha256(data: Bytes): Bytes;
  hmac(key: Bytes, data: Bytes): Bytes;
  /** ChaCha20-Poly1305 with a nonce of 12 bytes. The tag is the last 16 bytes. */
  seal(key: Bytes, nonce: Bytes, ad: Bytes, plain: Bytes): Bytes;
  /** Throws when it was not sealed with this key, nonce and `ad`. */
  open(key: Bytes, nonce: Bytes, ad: Bytes, sealed: Bytes): Bytes;
};

/** One direction each. Messages are read in the order they were written, or `read` throws; the connection is then over. */
export type Channel = { write(plain: Bytes): Bytes; read(sealed: Bytes): Bytes };

const NAME = "Noise_IK_25519_ChaChaPoly_SHA256"; // 32 bytes, so it is the first hash as it stands
const KEY = 32;
const TAG = 16;
const NONE = new Uint8Array(0);

const ascii = (text: string): Bytes => Uint8Array.from(text, (c) => c.charCodeAt(0));
function join(...parts: Bytes[]): Bytes {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

function cipher(p: Primitives, key: Bytes) {
  let count = 0;
  const nonce = (): Bytes => {
    if (count >= Number.MAX_SAFE_INTEGER) throw new Error("This connection is used up.");
    const bytes = new Uint8Array(12);
    const view = new DataView(bytes.buffer);
    view.setUint32(4, count % 2 ** 32, true);
    view.setUint32(8, Math.floor(count / 2 ** 32), true);
    return bytes;
  };
  return {
    seal(ad: Bytes, plain: Bytes): Bytes {
      const sealed = p.seal(key, nonce(), ad, plain);
      count++;
      return sealed;
    },
    /** One that fails does not count. */
    open(ad: Bytes, sealed: Bytes): Bytes {
      const plain = p.open(key, nonce(), ad, sealed);
      count++;
      return plain;
    },
  };
}

function symmetric(p: Primitives, prologue: Bytes, macPublic: Bytes) {
  let hash: Bytes = ascii(NAME);
  let chain: Bytes = hash;
  let box: ReturnType<typeof cipher> | null = null;
  const mix = (data: Bytes) => {
    hash = p.sha256(join(hash, data));
  };
  const derive = (input: Bytes): [Bytes, Bytes] => {
    const temp = p.hmac(chain, input);
    const first = p.hmac(temp, Uint8Array.of(1));
    return [first, p.hmac(temp, join(first, Uint8Array.of(2)))];
  };
  mix(prologue);
  mix(macPublic);
  return {
    mix,
    mixKey(shared: Bytes) {
      const [next, key] = derive(shared);
      chain = next;
      box = cipher(p, key);
    },
    seal(plain: Bytes): Bytes {
      const sealed = box!.seal(hash, plain);
      mix(sealed);
      return sealed;
    },
    open(sealed: Bytes): Bytes {
      const plain = box!.open(hash, sealed);
      mix(sealed);
      return plain;
    },
    /** What the phone writes with, then what the Mac writes with. */
    split: () => derive(NONE).map((key) => cipher(p, key)),
  };
}

const channel = (out: ReturnType<typeof cipher>, into: ReturnType<typeof cipher>): Channel => ({
  write: (plain) => out.seal(NONE, plain),
  read: (sealed) => into.open(NONE, sealed),
});

/** The phone's side: `first` goes to the Mac, and `finish` takes its answer. Throws unless that came from the Mac with this key. */
export function beginHandshake(p: Primitives, own: KeyPair, macPublic: Bytes, prologue: Bytes, payload: Bytes) {
  const s = symmetric(p, prologue, macPublic);
  const e = p.keyPair();
  s.mix(e.public);
  s.mixKey(p.dh(e.secret, macPublic));
  const sealedKey = s.seal(own.public);
  s.mixKey(p.dh(own.secret, macPublic));
  const first = join(e.public, sealedKey, s.seal(payload));
  return {
    first,
    finish(second: Bytes): { payload: Bytes; channel: Channel } {
      if (second.length < KEY + TAG) throw new Error("That is not an answer.");
      const theirs = second.slice(0, KEY);
      s.mix(theirs);
      s.mixKey(p.dh(e.secret, theirs));
      s.mixKey(p.dh(own.secret, theirs));
      const said = s.open(second.slice(KEY));
      const [phone, mac] = s.split();
      return { payload: said, channel: channel(phone, mac) };
    },
  };
}

/**
 * The Mac's side: reads a phone's first message. Throws when it was not written for this key. `phone` is the public key that wrote it, and
 * `payload` what it says; neither is sure to be from now until the channel has read a message.
 */
export function answerHandshake(p: Primitives, own: KeyPair, prologue: Bytes, first: Bytes) {
  if (first.length < KEY + KEY + TAG + TAG) throw new Error("That is not a beginning.");
  const s = symmetric(p, prologue, own.public);
  const theirs = first.slice(0, KEY);
  s.mix(theirs);
  s.mixKey(p.dh(own.secret, theirs));
  const phone = s.open(first.slice(KEY, KEY + KEY + TAG));
  s.mixKey(p.dh(own.secret, phone));
  const payload = s.open(first.slice(KEY + KEY + TAG));
  return {
    phone,
    payload,
    answer(said: Bytes): { second: Bytes; channel: Channel } {
      const e = p.keyPair();
      s.mix(e.public);
      s.mixKey(p.dh(e.secret, theirs));
      s.mixKey(p.dh(e.secret, phone));
      const second = join(e.public, s.seal(said));
      const [fromPhone, fromMac] = s.split();
      return { second, channel: channel(fromMac, fromPhone) };
    },
  };
}
