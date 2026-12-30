import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { backend } from "./micro-apps-db.mjs";

// The vault (apps/web/convex/lib/vault.ts), against a stand-in
// for AWS KMS: real RSA-OAEP keys held here, answering KMS's Decrypt as KMS
// does, and refusing a request that is not signed.

const REGION = "us-east-1";
const kmsKeys = new Map(); // KeyId -> CryptoKey (private)
let kmsCalls = [];
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };

async function makeKmsKey(id) {
  const pair = await crypto.subtle.generateKey(
    { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["encrypt", "decrypt"],
  );
  kmsKeys.set(id, pair.privateKey);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return Buffer.from(spki).toString("base64");
}

function useKmsKey(id, publicKey) {
  process.env.VAULT_KMS_KEY_ID = id;
  process.env.VAULT_KMS_PUBLIC_KEY = publicKey;
}

let vault, keycrypto, legacy, keys, jobs;
let key1;

beforeAll(async () => {
  process.env.AI_KEY_ENC_SECRET = "the-first-format-secret";
  process.env.VAULT_KMS_REGION = REGION;
  process.env.VAULT_AWS_ACCESS_KEY_ID = "AKIATEST";
  process.env.VAULT_AWS_SECRET_ACCESS_KEY = "test-secret-access-key";
  key1 = await makeKmsKey("arn:aws:kms:us-east-1:1:key/one");
  useKmsKey("arn:aws:kms:us-east-1:1:key/one", key1);
  globalThis.fetch = async (url, init) => {
    const request = new Request(url, init);
    if (request.url !== `https://kms.${REGION}.amazonaws.com/`) throw new Error(`unexpected fetch ${request.url}`);
    const auth = request.headers.get("authorization") ?? "";
    if (!auth.startsWith("AWS4-HMAC-SHA256 Credential=AKIATEST/") || !auth.includes(`/${REGION}/kms/aws4_request`)) {
      return Response.json({ __type: "UnrecognizedClientException" }, { status: 400 });
    }
    if (request.headers.get("x-amz-target") !== "TrentService.Decrypt") return Response.json({}, { status: 400 });
    const body = await request.json();
    kmsCalls.push(body.KeyId);
    const key = kmsKeys.get(body.KeyId);
    if (!key || body.EncryptionAlgorithm !== "RSAES_OAEP_SHA_256") return Response.json({ __type: "NotFoundException" }, { status: 400 });
    try {
      const plain = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, key, Buffer.from(body.CiphertextBlob, "base64"));
      return Response.json({ KeyId: body.KeyId, Plaintext: Buffer.from(plain).toString("base64") });
    } catch {
      return Response.json({ __type: "InvalidCiphertextException" }, { status: 400 });
    }
  };
  vault = await import("../apps/web/convex/lib/vault.ts");
  keycrypto = await import("../apps/web/convex/lib/keycrypto.ts");
  legacy = await import("../apps/web/convex/lib/legacyKeycrypto.ts");
  keys = await import("../apps/web/convex/vault/keys.ts");
  jobs = await import("../apps/web/convex/vault/jobs.ts");
  const b = backend();
  process.env.VAULT_GLOBAL_KEY = await jobs.createSharedLock._handler(b.ctx, {});
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

beforeEach(() => {
  vault.forgetUnwrappedLocks();
  kmsCalls = [];
});

test("Mates' shared lock: sealed anywhere, opened through KMS once, and the first format still opens", async () => {
  const sealed = await keycrypto.encryptSecret("xoxb-slack-token");
  expect(sealed).toStartWith("v2.g-");
  expect(sealed).not.toContain("xoxb");
  expect(await keycrypto.decryptSecret(sealed)).toBe("xoxb-slack-token");
  expect(await keycrypto.decryptSecret(await keycrypto.encryptSecret("second"))).toBe("second");
  // One unwrap for the lock, then the lock is held briefly.
  expect(kmsCalls).toEqual(["arn:aws:kms:us-east-1:1:key/one"]);

  const old = await legacy.legacyEncrypt("from before the vault");
  expect(await keycrypto.decryptSecret(old)).toBe("from before the vault");

  // Changed by one character: refused, without saying what it held.
  const tampered = sealed.slice(0, -6) + (sealed.at(-6) === "A" ? "B" : "A") + sealed.slice(-5);
  await expect(keycrypto.decryptSecret(tampered)).rejects.toThrow("could not be opened");
});

test("Without the vault's settings, secrets are written and read as before", async () => {
  const saved = process.env.VAULT_GLOBAL_KEY;
  delete process.env.VAULT_GLOBAL_KEY;
  try {
    expect(vault.vaultEnabled()).toBe(false);
    const c = await keycrypto.encryptSecret("plain old");
    expect(c.startsWith("v2.")).toBe(false);
    expect(await keycrypto.decryptSecret(c)).toBe("plain old");
  } finally {
    process.env.VAULT_GLOBAL_KEY = saved;
  }
});

function appBackend() {
  const b = backend();
  const a = b.add("microApps", { name: "A", slug: "a", status: "live" })._id;
  const c = b.add("microApps", { name: "C", slug: "c", status: "live" })._id;
  return { b, a, c };
}

test("each app has its own lock; deleting it makes the app's secrets unreadable for good", async () => {
  const { b, a, c } = appBackend();
  // Convex refuses RSA in a mutation: making an app's lock must not need it.
  const realEncrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  let rsaCalls = 0;
  crypto.subtle.encrypt = (...args) => (rsaCalls++, realEncrypt(...args));
  const sa = await keys.sealForAppInAction(b.ctx, a, "sk_live_app_a").finally(() => {
    crypto.subtle.encrypt = realEncrypt;
  });
  expect(rsaCalls).toBe(0);
  const sc = await keys.sealForAppInAction(b.ctx, c, "sk_live_app_c");
  expect(b.rows("vaultKeys")).toHaveLength(2);
  expect(sa.split(".")[1]).not.toBe(sc.split(".")[1]);
  // The same app keeps its lock.
  expect((await keys.sealForAppInAction(b.ctx, a, "again")).split(".")[1]).toBe(sa.split(".")[1]);
  expect(b.rows("vaultKeys")).toHaveLength(2);
  // Stored: a public key and the private key wrapped, never the private key itself.
  for (const row of b.rows("vaultKeys")) {
    expect(Object.keys(row).sort()).toEqual(["_creationTime", "_id", "appId", "createdAt", "publicKey", "wrapped", "wrappedBy"]);
    expect(row.wrappedBy).toBe(`g-${JSON.parse(process.env.VAULT_GLOBAL_KEY).id}`);
  }

  const lookup = keys.lockLookup(b.ctx);
  expect(await vault.openSecret(sa, lookup)).toBe("sk_live_app_a");
  expect(await vault.openSecret(sc, lookup)).toBe("sk_live_app_c");
  await expect(vault.openSecret(sa)).rejects.toThrow("without a way to find its lock");

  await keys.deleteAppLocks(b.ctx, a);
  vault.forgetUnwrappedLocks();
  await expect(vault.openSecret(sa, lookup)).rejects.toThrow("no longer exists");
  expect(await vault.openSecret(sc, lookup)).toBe("sk_live_app_c");
});

test("reseal moves every stored secret, in any table, under its current lock", async () => {
  const { b, a } = appBackend();
  const old = (v) => legacy.legacyEncrypt(v);
  const appSecret = b.add("microAppSecrets", { appId: a, space: "live", name: "STRIPE_KEY", cipher: await old("sk_1"), source: "owner", updatedAt: 1 })._id;
  const session = b.add("microAppSessions", { appId: a, previewTrafficCipher: await old("traffic-1") })._id;
  const plugin = b.add("matePluginConnections", { encryptedAccessToken: await old("ya29.access"), encryptedRefreshToken: await old("1//refresh") })._id;
  const deletedApp = b.add("microApps", { name: "Gone", slug: "gone", status: "deleted" })._id;
  b.add("microAppSecrets", { appId: deletedApp, space: "live", name: "X", cipher: await old("x"), source: "owner", updatedAt: 1 });
  const goneSession = b.add("microAppSessions", { appId: deletedApp, previewTrafficCipher: await old("old-traffic") })._id;

  await b.ctx.runAction("vault/jobs:reseal", {});
  await b.drain(["vault/jobs:reseal"]);

  const get = (id) => b.rows(id.split(":")[0]).find((r) => r._id === id);
  const lookup = keys.lockLookup(b.ctx);
  expect(get(appSecret).cipher).toStartWith("v2.a-");
  expect(await vault.openSecret(get(appSecret).cipher, lookup)).toBe("sk_1");
  expect(await vault.openSecret(get(session).previewTrafficCipher, lookup)).toBe("traffic-1");
  expect(get(plugin).encryptedAccessToken).toStartWith("v2.g-");
  expect(await vault.openSecret(get(plugin).encryptedRefreshToken)).toBe("1//refresh");
  // A deleted app's leftovers are not given a lock.
  expect(b.rows("vaultKeys").filter((k) => k.appId === deletedApp)).toHaveLength(0);
  // and its leftover preview token is cleared rather than re-sealed.
  expect(get(goneSession).previewTrafficCipher).toBeUndefined();

  // Run again: nothing left to do.
  const before = JSON.stringify(b.rows("microAppSecrets"));
  await b.ctx.runAction("vault/jobs:reseal", {});
  await b.drain(["vault/jobs:reseal"]);
  expect(JSON.stringify(b.rows("microAppSecrets"))).toBe(before);
});

test("a new master key re-wraps only the shared lock; every secret still opens, only through the new key", async () => {
  const { b, a } = appBackend();
  const sealed = await keys.sealForAppInAction(b.ctx, a, "live-key");
  const shared = await keycrypto.encryptSecret("shared-secret");
  const rowsBefore = JSON.stringify(b.rows("vaultKeys"));

  const key2 = await makeKmsKey("arn:aws:kms:us-east-1:1:key/two");
  useKmsKey("arn:aws:kms:us-east-1:1:key/two", key2);
  const newGlobal = await b.ctx.runAction("vault/jobs:rewrapSharedLock", {});
  expect(JSON.parse(newGlobal).kmsKeyId).toBe("arn:aws:kms:us-east-1:1:key/two");
  expect(JSON.parse(newGlobal).publicKey).toBe(JSON.parse(process.env.VAULT_GLOBAL_KEY).publicKey);
  // From here on (and in the tests below) key two is the master key.
  process.env.VAULT_GLOBAL_KEY = newGlobal;
  // App locks hang off the shared lock: untouched.
  expect(JSON.stringify(b.rows("vaultKeys"))).toBe(rowsBefore);

  // The old key is gone, as it would be once scheduled for deletion.
  kmsKeys.delete("arn:aws:kms:us-east-1:1:key/one");
  vault.forgetUnwrappedLocks();
  kmsCalls = [];
  expect(await vault.openSecret(sealed, keys.lockLookup(b.ctx))).toBe("live-key");
  expect(await vault.openSecret(shared)).toBe("shared-secret");
  expect(kmsCalls).toEqual(["arn:aws:kms:us-east-1:1:key/two"]);
});

test("a new shared lock: app locks re-wrapped to it, shared secrets re-sealed, the old one retired", async () => {
  const { b, a } = appBackend();
  const appRow = b.add("microAppSecrets", { appId: a, space: "live", name: "K", cipher: await keys.sealForAppInAction(b.ctx, a, "app-value"), source: "owner", updatedAt: 1 })._id;
  const plugin = b.add("matePluginConnections", { encryptedAccessToken: await keycrypto.encryptSecret("plugin-token") })._id;

  const old = process.env.VAULT_GLOBAL_KEY;
  process.env.VAULT_GLOBAL_KEY = await b.ctx.runAction("vault/jobs:createSharedLock", {});
  process.env.VAULT_RETIRED_GLOBAL_KEYS = JSON.stringify([JSON.parse(old)]);
  const newId = JSON.parse(process.env.VAULT_GLOBAL_KEY).id;
  await b.ctx.runAction("vault/jobs:rewrapAppLocks", {});
  await b.drain(["vault/jobs:rewrapAppLocks"]);
  await b.ctx.runAction("vault/jobs:reseal", {});
  await b.drain(["vault/jobs:reseal"]);
  expect(b.rows("vaultKeys").every((k) => k.wrappedBy === `g-${newId}`)).toBe(true);
  expect(b.rows("matePluginConnections").find((r) => r._id === plugin).encryptedAccessToken).toStartWith(`v2.g-${newId}.`);

  // The old shared lock removed: everything still opens.
  delete process.env.VAULT_RETIRED_GLOBAL_KEYS;
  vault.forgetUnwrappedLocks();
  expect(await vault.openSecret(b.rows("microAppSecrets").find((r) => r._id === appRow).cipher, keys.lockLookup(b.ctx))).toBe("app-value");
  expect(await vault.openSecret(b.rows("matePluginConnections").find((r) => r._id === plugin).encryptedAccessToken)).toBe("plugin-token");
});

test("a new lock for one app: its secrets re-sealed, the old lock dropped", async () => {
  const { b, a, c } = appBackend();
  const row = b.add("microAppSecrets", { appId: a, space: "live", name: "K", cipher: await keys.sealForAppInAction(b.ctx, a, "v1"), source: "owner", updatedAt: 1 })._id;
  const other = b.add("microAppSecrets", { appId: c, space: "live", name: "K", cipher: await keys.sealForAppInAction(b.ctx, c, "c1"), source: "owner", updatedAt: 1 })._id;
  const oldRef = b.rows("microAppSecrets").find((r) => r._id === row).cipher.split(".")[1];
  const otherBefore = b.rows("microAppSecrets").find((r) => r._id === other).cipher;

  await b.ctx.runAction("vault/jobs:rotateAppLock", { appId: a });
  await b.drain(["vault/jobs:reseal"]);
  const now = b.rows("microAppSecrets").find((r) => r._id === row).cipher;
  expect(now.split(".")[1]).not.toBe(oldRef);
  expect(await vault.openSecret(now, keys.lockLookup(b.ctx))).toBe("v1");
  expect(b.rows("microAppSecrets").find((r) => r._id === other).cipher).toBe(otherBefore);

  expect(await b.ctx.runMutation("vault/jobs:dropRetiredLocks", { appId: a })).toBe(1);
  expect(b.rows("vaultKeys").filter((k) => k.appId === a)).toHaveLength(1);
});

test("a request KMS refuses fails plainly, never with the secret in the message", async () => {
  const savedKey = process.env.VAULT_AWS_SECRET_ACCESS_KEY;
  process.env.VAULT_AWS_ACCESS_KEY_ID = "AKIAWRONG";
  try {
    const sealed = await keycrypto.encryptSecret("never-in-an-error");
    vault.forgetUnwrappedLocks();
    const error = await keycrypto.decryptSecret(sealed).catch((e) => e);
    expect(error.message).toContain("KMS Decrypt failed (400 UnrecognizedClientException");
    expect(error.message).not.toContain("never-in-an-error");
  } finally {
    process.env.VAULT_AWS_ACCESS_KEY_ID = "AKIATEST";
    process.env.VAULT_AWS_SECRET_ACCESS_KEY = savedKey;
  }
});
