import { AwsClient } from "aws4fetch";

// AWS KMS, for the vault (./vault.ts): one asymmetric key (RSA_4096,
// ENCRYPT_DECRYPT) whose private half never leaves AWS. Wrapping is done
// here with its public half, so a mutation can wrap without calling out;
// unwrapping is KMS's Decrypt, from an action, signed with an access key
// whose only permission is kms:Decrypt on that key. Every unwrap is logged
// by AWS (CloudTrail).

export const KMS_ALGORITHM = "RSAES_OAEP_SHA_256";

export type KmsConfig = {
  keyId: string;
  region: string;
  publicKey: Uint8Array; // DER SubjectPublicKeyInfo, as KMS GetPublicKey returns it
  accessKeyId: string;
  secretAccessKey: string;
};

/** The vault's KMS settings, or null when this deployment has none. */
export function kmsFromEnv(env: Record<string, string | undefined> = process.env): KmsConfig | null {
  const keyId = env.VAULT_KMS_KEY_ID?.trim();
  const region = env.VAULT_KMS_REGION?.trim();
  const publicKey = env.VAULT_KMS_PUBLIC_KEY?.trim();
  const accessKeyId = env.VAULT_AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.VAULT_AWS_SECRET_ACCESS_KEY?.trim();
  if (!keyId || !region || !publicKey || !accessKeyId || !secretAccessKey) return null;
  const binary = atob(publicKey);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) der[i] = binary.charCodeAt(i);
  return { keyId, region, publicKey: der, accessKeyId, secretAccessKey };
}

/** Wraps a small secret (an X25519 private key) for the KMS key, locally, with its public half. */
export async function kmsWrap(publicKeyDer: Uint8Array, plain: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("spki", new Uint8Array(publicKeyDer), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  return new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, key, new Uint8Array(plain)));
}

export class KmsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "KmsError";
  }
}

/** KMS Decrypt: unwraps what kmsWrap wrapped for `keyId`. Only in an action. */
export async function kmsUnwrap(config: Pick<KmsConfig, "region" | "accessKeyId" | "secretAccessKey">, keyId: string, wrapped: Uint8Array): Promise<Uint8Array> {
  const aws = new AwsClient({ accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, service: "kms", region: config.region });
  let binary = "";
  for (const b of wrapped) binary += String.fromCharCode(b);
  const res = await aws.fetch(`https://kms.${config.region}.amazonaws.com/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": "TrentService.Decrypt" },
    body: JSON.stringify({ KeyId: keyId, CiphertextBlob: btoa(binary), EncryptionAlgorithm: KMS_ALGORITHM }),
  });
  const body = (await res.json().catch(() => null)) as { Plaintext?: string; __type?: string; message?: string; Message?: string } | null;
  if (!res.ok || !body?.Plaintext) {
    // Never the request or the plaintext in an error: only what KMS said.
    throw new KmsError(`KMS Decrypt failed (${res.status} ${body?.__type ?? ""} ${body?.message ?? body?.Message ?? ""})`.trim(), res.status);
  }
  const plain = atob(body.Plaintext);
  const out = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) out[i] = plain.charCodeAt(i);
  return out;
}
