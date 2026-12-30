// The signed header that tells an app who is visiting. The app verifies it
// with its CASURO_GATEWAY_SECRET; the starter app checks the same formula
// (src/casuro/signature.ts). The message names
// the method and path, so a header captured on one request cannot be
// replayed on another within its 60 s.

import { base64urlEncodeText, hmacHex, hmacHexVerify } from "./encoding.ts";
import type { Visitor } from "./types.ts";

export const VISITOR_HEADER = "x-casuro-visitor";
export const TIMESTAMP_HEADER = "x-casuro-timestamp";
export const SIGNATURE_HEADER = "x-casuro-signature";

export function encodeVisitor(visitor: Visitor): string {
  // Only the agreed fields, in a fixed order, whatever else the object carries.
  const { id, email, name, role } = visitor;
  return base64urlEncodeText(JSON.stringify({ id, email, name, role }));
}

// `pathname` is the forwarded URL's path as the WHATWG URL parser gives it,
// without the query; `method` is upper-cased here so both sides agree.
export function signatureMessage(
  appId: string,
  timestamp: string,
  method: string,
  pathname: string,
  visitorHeader: string | null,
): string {
  return `${appId}.${timestamp}.${method.toUpperCase()}.${pathname}.${visitorHeader ?? ""}`;
}

export type GatewayHeaders = {
  [VISITOR_HEADER]?: string;
  [TIMESTAMP_HEADER]: string;
  [SIGNATURE_HEADER]: string;
};

export async function gatewayHeaders(input: {
  appId: string;
  gatewaySecret: string;
  method: string;
  pathname: string;
  visitor: Visitor | null;
  now: number;
}): Promise<GatewayHeaders> {
  const visitorHeader = input.visitor ? encodeVisitor(input.visitor) : null;
  const timestamp = String(Math.floor(input.now));
  const signature = await hmacHex(
    input.gatewaySecret,
    signatureMessage(input.appId, timestamp, input.method, input.pathname, visitorHeader),
  );
  const headers: GatewayHeaders = { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature };
  if (visitorHeader) headers[VISITOR_HEADER] = visitorHeader;
  return headers;
}

// What an app does on its side; kept here so the gateway's tests check the
// same formula the starter implements.
export async function verifyGatewayHeaders(input: {
  appId: string;
  gatewaySecret: string;
  method: string;
  // The request URL as the app received it; only its path is signed.
  url: string;
  visitorHeader: string | null;
  timestamp: string | null;
  signature: string | null;
  now: number;
  maxSkewMs?: number;
}): Promise<boolean> {
  if (!input.timestamp || !input.signature || !/^\d+$/.test(input.timestamp)) return false;
  if (Math.abs(input.now - Number(input.timestamp)) > (input.maxSkewMs ?? 60_000)) return false;
  let pathname: string;
  try {
    pathname = new URL(input.url).pathname;
  } catch {
    return false;
  }
  return hmacHexVerify(
    input.gatewaySecret,
    signatureMessage(input.appId, input.timestamp, input.method, pathname, input.visitorHeader),
    input.signature,
  );
}

// Every incoming x-casuro-* header goes, so only the gateway can name a visitor.
export function stripCasuroHeaders(headers: Headers): void {
  const names: string[] = [];
  headers.forEach((_value, name) => {
    if (name.toLowerCase().startsWith("x-casuro-")) names.push(name);
  });
  for (const name of names) headers.delete(name);
}
