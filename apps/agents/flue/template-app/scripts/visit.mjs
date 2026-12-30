#!/usr/bin/env node
// Requests a page of the app running in this sandbox as the gateway would
// send it: signed with this space's CASURO_GATEWAY_SECRET, as a visitor you
// choose. The builder uses it to check pages, since an unsigned request
// gets 403. It runs only where the
// secret is in .env.local, which is the preview sandbox, never live.
//
//   node scripts/visit.mjs /path [--as admin|member|none] [--method POST] [--data '{"a":1}']
//   node scripts/visit.mjs /api/jobs/name --job [--data '{"a":1}']
//
// --job calls a job route as Mates' clock would: POST, no visitor, and
// the job mark isJob() checks (src/casuro/job-header.ts).
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

function readEnv(file) {
  const env = {};
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return env;
  }
  for (const line of text.split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match) continue;
    let value = match[2];
    if (value.startsWith('"') && value.endsWith('"')) value = JSON.parse(value);
    env[match[1]] = value;
  }
  return env;
}

export function signedHeaders({ appId, secret, method, pathname, visitor, now = Date.now() }) {
  const timestamp = String(now);
  const visitorHeader = visitor ? Buffer.from(JSON.stringify(visitor)).toString("base64url") : "";
  const signature = createHmac("sha256", secret)
    .update(`${appId}.${timestamp}.${method.toUpperCase()}.${pathname}.${visitorHeader}`)
    .digest("hex");
  return {
    ...(visitorHeader ? { "x-casuro-visitor": visitorHeader } : {}),
    "x-casuro-timestamp": timestamp,
    "x-casuro-signature": signature,
  };
}

// The mark the gateway adds to a call from Mates' clock, as
// src/casuro/job-header.ts checks it.
export function jobHeaders({ appId, secret, method, pathname, now = Date.now() }) {
  const header = Buffer.from(JSON.stringify({ id: `try-${now}`, attempt: 1, source: "owner", at: now })).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`job.${appId}.${method.toUpperCase()}.${pathname}.${header}`)
    .digest("hex");
  return { "casuro-job": header, "casuro-job-signature": signature };
}

async function main() {
  const args = process.argv.slice(2);
  const path = args.find((a) => a.startsWith("/")) ?? "/";
  const option = (name) => {
    const i = args.indexOf(`--${name}`);
    return i === -1 ? undefined : args[i + 1];
  };
  const job = args.includes("--job");
  const as = job ? "none" : (option("as") ?? "admin");
  const method = job ? "POST" : (option("method") ?? "GET").toUpperCase();
  const data = option("data");

  const env = { ...readEnv(".env.local"), ...process.env };
  const appId = env.CASURO_APP_ID;
  const secret = env.CASURO_GATEWAY_SECRET;
  if (!appId || !secret) {
    console.error("CASURO_APP_ID and CASURO_GATEWAY_SECRET are not set; this runs only in the preview sandbox.");
    process.exit(2);
  }
  // The person the preview signs in: the app's creator, as CASURO_DEV_VISITOR names them.
  let visitor = null;
  if (as !== "none") {
    let base = { id: "preview-visitor", email: "preview@casuro.invalid", name: "Preview" };
    try {
      base = { ...base, ...JSON.parse(env.CASURO_DEV_VISITOR ?? "{}") };
    } catch {}
    visitor = { id: base.id, email: base.email, name: base.name ?? null, role: as === "member" ? "member" : "admin" };
  }
  const url = new URL(path, `http://127.0.0.1:${env.PORT ?? 3000}`);
  const response = await fetch(url, {
    method,
    headers: {
      ...signedHeaders({ appId, secret, method, pathname: url.pathname, visitor }),
      ...(job ? jobHeaders({ appId, secret, method, pathname: url.pathname }) : {}),
      ...(data ? { "content-type": "application/json" } : {}),
    },
    body: data,
    redirect: "manual",
  });
  console.log(`${response.status} ${response.statusText}`);
  const location = response.headers.get("location");
  if (location) console.log(`location: ${location}`);
  console.log((await response.text()).slice(0, 4000));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
