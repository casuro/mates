// The encryption between the iPhone app and the Mac app (apps/web/src/lib/phone-link/noise.ts), with the cryptography each app
// hands in. A transcript that another implementation wrote says that it is Noise and not only something both ends agree on.

import { expect, test } from "bun:test";
import { chacha20poly1305 } from "../apps/desktop/node_modules/@noble/ciphers/chacha.js";
import { x25519 } from "../apps/desktop/node_modules/@noble/curves/ed25519.js";
import { hmac } from "../apps/desktop/node_modules/@noble/hashes/hmac.js";
import { sha256 } from "../apps/desktop/node_modules/@noble/hashes/sha2.js";
import { answerHandshake, beginHandshake } from "../apps/web/src/lib/phone-link/noise.ts";

const NOBLE = {
  keyPair() { const secret = x25519.utils.randomSecretKey(); return { secret, public: x25519.getPublicKey(secret) }; },
  dh: (s, p) => x25519.getSharedSecret(s, p),
  sha256: (d) => sha256(d),
  hmac: (k, d) => hmac(sha256, k, d),
  seal: (k, n, ad, plain) => chacha20poly1305(k, n, ad).encrypt(plain),
  open: (k, n, ad, sealed) => chacha20poly1305(k, n, ad).decrypt(sealed),
};
const say = (text) => new TextEncoder().encode(text), heard = (bytes) => new TextDecoder().decode(bytes);
const P = say("mates-phone-link/1");

function both() {
  const phone = NOBLE.keyPair(), mac = NOBLE.keyPair();
  const begun = beginHandshake(NOBLE, phone, mac.public, P, say("hello"));
  const got = answerHandshake(NOBLE, mac, P, begun.first);
  const { second, channel } = got.answer(say("welcome"));
  return { phone, mac, begun, got, second, onMac: channel };
}

test("the two find each other, and each reads what the other wrote", () => {
  const { phone, begun, got, second, onMac } = both();
  expect(heard(got.payload)).toBe("hello");
  expect(got.phone).toEqual(phone.public);
  const { payload, channel: onPhone } = begun.finish(second);
  expect(heard(payload)).toBe("welcome");
  for (const text of ["one", "two", "", "ü".repeat(100_000)]) {
    expect(heard(onMac.read(onPhone.write(say(text))))).toBe(text);
    expect(heard(onPhone.read(onMac.write(say(text))))).toBe(text);
  }
});

test("a Mac with another key, or that means another protocol, reads nothing", () => {
  const { begun, mac } = both();
  expect(() => answerHandshake(NOBLE, NOBLE.keyPair(), P, begun.first)).toThrow();
  expect(() => answerHandshake(NOBLE, mac, say("another"), begun.first)).toThrow();
});

test("any changed byte is noticed", () => {
  const { begun, mac, second } = both();
  for (const at of [0, 40, begun.first.length - 1]) { const bad = begun.first.slice(); bad[at] ^= 1; expect(() => answerHandshake(NOBLE, mac, P, bad)).toThrow(); }
  const bad = second.slice(); bad[bad.length - 1] ^= 1;
  expect(() => begun.finish(bad)).toThrow();
});

test("a message is read once, in its place, and never by the one who wrote it", () => {
  const { begun, second, onMac } = both();
  const { channel: onPhone } = begun.finish(second);
  const one = onPhone.write(say("one")), two = onPhone.write(say("two"));
  expect(() => onMac.read(two)).toThrow();
  expect(heard(onMac.read(one))).toBe("one");
  expect(() => onMac.read(one)).toThrow();
  expect(heard(onMac.read(two))).toBe("two");
  expect(() => onPhone.read(onPhone.write(say("mine")))).toThrow();
});

test("a first message sent again gets an answer its sender can do nothing with", () => {
  const { begun, mac } = both();
  const again = answerHandshake(NOBLE, mac, P, begun.first).answer(say("welcome"));
  expect(() => again.channel.read(begun.first)).toThrow();
});

test("too short is refused before anything is worked out", () => {
  expect(() => answerHandshake(NOBLE, NOBLE.keyPair(), P, new Uint8Array(95))).toThrow("beginning");
  expect(() => both().begun.finish(new Uint8Array(47))).toThrow("answer");
});

/** Written by the Python package noiseprotocol 0.3.1, with the keys below. */
const WRITTEN = {
  "first": "bb50ff9e82a574cfbf820e97f60fb9c143ec7415cf514f8cfd98eff59e059614cba1668e3dbcc70cf0e0d5c0d2aa58ad7a7675df63d188ab99e083a98358429794523dc70192a7cb7cf4663ac631d380095202d0b3b1119c55427f9eb55f71356453f2715f",
  "second": "f74e5bb7515d565274967af75d88497dc6fc7fcd607da9dd91a617db86ad0110412ae5349da10369bc2a8c164b807bc720d7bead7c9008",
  "phone": [
    "69274916efa6b5e3f300c7ad02c5606f152708",
    "39c652fac3d29e3efd11478c14d646cc117d99"
  ],
  "mac": [
    "a60d5073dfe1886a7807bce6149f695d86c543",
    "b1e86c42521c2f80be840a2a98a12193a0f7c4"
  ]
};

test("byte for byte what another implementation of Noise writes", () => {
  const hex = (bytes) => Buffer.from(bytes).toString("hex");
  const pair = (n) => { const secret = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) % 256); return { secret, public: x25519.getPublicKey(secret) }; };
  const [phone, mac] = [pair(1), pair(2)], using = (n) => ({ ...NOBLE, keyPair: () => pair(n) });
  const begun = beginHandshake(using(3), phone, mac.public, P, say("hello"));
  expect(hex(begun.first)).toBe(WRITTEN.first);
  const { second, channel: onMac } = answerHandshake(using(4), mac, P, begun.first).answer(say("welcome"));
  expect(hex(second)).toBe(WRITTEN.second);
  const { channel: onPhone } = begun.finish(second);
  expect(["one", "two"].map((t) => hex(onPhone.write(say(t))))).toEqual(WRITTEN.phone);
  expect(["one", "two"].map((t) => hex(onMac.write(say(t))))).toEqual(WRITTEN.mac);
});
