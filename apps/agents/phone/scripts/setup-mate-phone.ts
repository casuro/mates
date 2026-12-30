// Wires one environment's phone line for mates through one carrier: on the
// carrier, what sends every call on our numbers to LiveKit and accepts
// LiveKit's outbound calls; on LiveKit, the inbound trunk (shared by every
// carrier, accepting each one's signalling addresses), an outbound trunk
// back to this carrier, and the dispatch rule that hands each caller their
// own room with the `mate-phone` agent.
//
//   cd apps/agents/phone
//   bun run scripts/setup-mate-phone.ts dev <project>.sip.livekit.cloud plivo
//   bun run scripts/setup-mate-phone.ts prod <project>.sip.livekit.cloud plivo
//
// The carrier is telnyx (the default) or plivo. Needs the target project's
// LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and TELNYX_API_KEY or
// PLIVO_AUTH_ID and PLIVO_AUTH_TOKEN, in the environment. Safe to run again:
// whatever already exists is reused. The SIP password is generated here and
// handed straight to the carrier and LiveKit; it is never printed. Prints
// the ids to store: TELNYX_SIP_CONNECTION_ID and LIVEKIT_OUTBOUND_TRUNK_ID,
// or PLIVO_INBOUND_TRUNK_ID and LIVEKIT_OUTBOUND_TRUNK_ID_PLIVO, and
// LIVEKIT_PHONE_DISPATCH_RULE_ID.
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { SIPTransport } from "@livekit/protocol";
import { RoomAgentDispatch, RoomConfiguration, SipClient } from "livekit-server-sdk";

const AGENT_NAME = "mate-phone";
const ROOM_PREFIX = "phone-";

// Telnyx's SIP signalling subnets, all regions (sip.telnyx.com). Only these
// may place calls into the inbound trunk.
const TELNYX_SIGNALLING = [
  "192.76.120.0/24",
  "64.16.250.0/24",
  "185.246.41.128/25",
  "185.246.42.128/28",
  "103.115.244.128/25",
];

// Plivo Zentrunk's signalling blocks, all regions
// (plivo.com/docs/sip-trunking/concepts/technical-specifications).
const PLIVO_SIGNALLING = [
  "13.52.9.0/25",
  "216.120.187.128/26",
  "18.214.109.128/25",
  "18.215.142.0/26",
  "204.89.148.128/26",
  "3.120.121.128/26",
  "18.228.70.64/26",
  "13.238.202.192/26",
];

// The fields of Telnyx's responses this script reads.
interface VoiceProfile {
  id: string;
  name: string;
}
interface FqdnConnection {
  id: string;
  connection_name: string;
}
interface Fqdn {
  fqdn: string;
}
interface TelnyxErrorBody {
  errors?: { code?: string; title?: string; detail?: string }[];
}

async function telnyx<T>(method: string, path: string, body?: object): Promise<T> {
  const res = await fetch(`https://api.telnyx.com/v2${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as { data: T } & TelnyxErrorBody;
  if (!res.ok) throw new Error(`Telnyx ${method} ${path}: ${res.status} ${JSON.stringify(json.errors ?? json)}`);
  return json.data;
}

const alnum = (n: number) =>
  [...randomBytes(n)].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

// The fields of Plivo Zentrunk's responses this script reads.
interface PlivoUri {
  uri_uuid: string;
  name: string;
}
interface PlivoTrunk {
  trunk_id: string;
  name: string;
  trunk_domain?: string;
}

async function plivo<T>(method: string, path: string, body?: object): Promise<T> {
  const id = process.env.PLIVO_AUTH_ID!;
  const res = await fetch(`https://api.plivo.com/v1/Account/${id}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${process.env.PLIVO_AUTH_TOKEN}`).toString("base64")}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Plivo ${method} ${path}: ${res.status} ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/** A Zentrunk list, every page. */
async function plivoList<T>(path: string): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += 20) {
    const page = await plivo<{ objects?: T[]; meta?: { total_count?: number } }>("GET", `${path}?limit=20&offset=${offset}`);
    all.push(...(page.objects ?? []));
    if ((page.objects ?? []).length < 20) return all;
  }
}

/** The outbound trunk's termination domain, `<trunk_id>.zt.plivo.com`. */
async function plivoTrunkDomain(trunkId: string): Promise<string> {
  const trunk = await plivo<PlivoTrunk & { object?: PlivoTrunk }>("GET", `/Zentrunk/Trunk/${trunkId}/`);
  const domain = trunk.object?.trunk_domain ?? trunk.trunk_domain;
  if (!domain) throw new Error(`Plivo trunk ${trunkId} has no trunk_domain`);
  return domain;
}

type Sip = SipClient;
interface Lines {
  /** KEY=value lines for the env stores. */
  env: string[];
}

/** LiveKit's inbound trunk, shared by the carriers: made if missing, with `addresses` added to what it accepts. */
async function inboundTrunk(sip: Sip, name: string, addresses: string[]) {
  let inbound = (await sip.listSipInboundTrunk()).find((t) => t.name === name);
  if (!inbound) return await sip.createSipInboundTrunk(name, [], { allowedAddresses: addresses });
  // No Krisp on the trunk: the phone agent cleans the audio itself with
  // LiveKit's telephony model, and their guidance is one method, the
  // agent's, for a call an agent handles. Trunks made before 2026-10-27
  // had it on; turn it off.
  const missing = addresses.filter((a) => !inbound!.allowedAddresses.includes(a));
  if (inbound.krispEnabled || missing.length > 0) {
    inbound.krispEnabled = false;
    inbound.allowedAddresses = [...inbound.allowedAddresses, ...missing];
    inbound = await sip.updateSipInboundTrunk(inbound.sipTrunkId, inbound);
  }
  return inbound;
}

async function setupTelnyx(sip: Sip, env: string, sipHost: string, name: string): Promise<Lines> {
  if (!process.env.TELNYX_API_KEY) throw new Error("TELNYX_API_KEY is not set");
  // Telnyx: an outbound voice profile limited to US destinations.
  const profiles = await telnyx<VoiceProfile[]>("GET", `/outbound_voice_profiles?filter[name][contains]=${name}`);
  const profile =
    profiles.find((p) => p.name === name) ??
    (await telnyx<VoiceProfile>("POST", "/outbound_voice_profiles", {
      name,
      traffic_type: "conversational",
      service_plan: "global",
      whitelisted_destinations: ["US"],
    }));

  // Telnyx: the FQDN connection, with fresh credentials whenever LiveKit's
  // outbound trunk has to be (re)created, since the password is never stored.
  const outboundTrunks = await sip.listSipOutboundTrunk();
  let outbound = outboundTrunks.find((t) => t.name === name);
  const connections = await telnyx<FqdnConnection[]>("GET", `/fqdn_connections?filter[connection_name][contains]=${name}`);
  let connection = connections.find((c) => c.connection_name === name);
  let credentials: { user: string; password: string } | undefined;
  if (!connection || !outbound) credentials = { user: `casuro${env}${alnum(8)}`, password: alnum(32) };
  const connectionFields = {
    active: true,
    anchorsite_override: "Latency",
    connection_name: name,
    transport_protocol: "TCP",
    inbound: { ani_number_format: "+E.164", dnis_number_format: "+e164" },
    outbound: { outbound_voice_profile_id: profile.id },
    ...(credentials && { user_name: credentials.user, password: credentials.password }),
  };
  connection = connection
    ? await telnyx<FqdnConnection>("PATCH", `/fqdn_connections/${connection.id}`, connectionFields)
    : await telnyx<FqdnConnection>("POST", "/fqdn_connections", connectionFields);

  // Telnyx: LiveKit as the connection's destination.
  const fqdns = await telnyx<Fqdn[]>("GET", `/fqdns?filter[connection_id]=${connection.id}`);
  if (!fqdns.some((f) => f.fqdn === sipHost)) {
    await telnyx("POST", "/fqdns", { connection_id: connection.id, fqdn: sipHost, port: 5060, dns_record_type: "a" });
  }

  // LiveKit: calls out through Telnyx, from whichever mate's number the call
  // names (`sip_number` on CreateSIPParticipant), hence the wildcard.
  if (outbound && credentials) {
    outbound = await sip.updateSipOutboundTrunkFields(outbound.sipTrunkId, {
      authUsername: credentials.user,
      authPassword: credentials.password,
    });
  } else if (!outbound) {
    outbound = await sip.createSipOutboundTrunk(name, "sip.telnyx.com", ["*"], {
      transport: SIPTransport.SIP_TRANSPORT_TCP,
      destinationCountry: "US",
      authUsername: credentials!.user,
      authPassword: credentials!.password,
      // Without it Telnyx may match the call to another connection by source
      // IP and skip the digest challenge.
      headers: { "X-Telnyx-Username": credentials!.user },
    });
  }
  return { env: [`TELNYX_SIP_CONNECTION_ID=${connection.id}`, `LIVEKIT_OUTBOUND_TRUNK_ID=${outbound.sipTrunkId}`] };
}

async function setupPlivo(sip: Sip, sipHost: string, name: string): Promise<Lines> {
  for (const key of ["PLIVO_AUTH_ID", "PLIVO_AUTH_TOKEN"]) {
    if (!process.env[key]) throw new Error(`${key} is not set`);
  }
  // Plivo: LiveKit as the origination URI, and the inbound trunk numbers
  // are rented onto (convex/lib/plivo.ts buys with it as their app).
  const uris = await plivoList<PlivoUri>("/Zentrunk/URI/");
  const uri =
    uris.find((u) => u.name === name) ??
    (await plivo<PlivoUri>("POST", "/Zentrunk/URI/", { name, uri: `${sipHost};transport=tcp` }));
  const trunks = await plivoList<PlivoTrunk>("/Zentrunk/Trunk/");
  const inboundName = `${name}-inbound`;
  const plivoInbound =
    trunks.find((t) => t.name === inboundName) ??
    (await plivo<PlivoTrunk>("POST", "/Zentrunk/Trunk/", {
      name: inboundName,
      trunk_direction: "inbound",
      primary_uri_uuid: uri.uri_uuid,
    }));

  // Plivo: the outbound trunk LiveKit signs in to, with a fresh credential
  // whenever LiveKit's outbound trunk has to be (re)created, since the
  // password is never stored.
  const outboundName = `${name}-plivo`;
  let outbound = (await sip.listSipOutboundTrunk()).find((t) => t.name === outboundName);
  const plivoOutboundName = `${name}-outbound`;
  let plivoOutbound = trunks.find((t) => t.name === plivoOutboundName);
  let credentials: { user: string; password: string } | undefined;
  if (!plivoOutbound || !outbound) {
    // Plivo's limits: a 5 to 20 character username, and a 5 to 20
    // character password with at least one special character.
    credentials = { user: `casuro${alnum(12)}`, password: `${alnum(18)}#!` };
    const credential = await plivo<{ credential_uuid: string }>("POST", "/Zentrunk/Credential/", {
      name: `${name}-${alnum(6)}`,
      username: credentials.user,
      password: credentials.password,
    });
    plivoOutbound = plivoOutbound
      ? (await plivo("POST", `/Zentrunk/Trunk/${plivoOutbound.trunk_id}/`, {
          // Plivo wants the direction repeated on an update.
          name: plivoOutboundName,
          trunk_direction: "outbound",
          credential_uuid: credential.credential_uuid,
        }),
        plivoOutbound)
      : await plivo<PlivoTrunk>("POST", "/Zentrunk/Trunk/", {
          name: plivoOutboundName,
          trunk_direction: "outbound",
          credential_uuid: credential.credential_uuid,
        });
  }
  const domain = await plivoTrunkDomain(plivoOutbound.trunk_id);

  // LiveKit: calls out through Plivo, from whichever mate's number the call
  // names (`sip_number` on CreateSIPParticipant), hence the wildcard.
  if (outbound && credentials) {
    // The domain is the trunk's id, which does not change; only the credential does.
    outbound = await sip.updateSipOutboundTrunkFields(outbound.sipTrunkId, {
      authUsername: credentials.user,
      authPassword: credentials.password,
    });
  } else if (!outbound) {
    outbound = await sip.createSipOutboundTrunk(outboundName, domain, ["*"], {
      transport: SIPTransport.SIP_TRANSPORT_TCP,
      destinationCountry: "US",
      authUsername: credentials!.user,
      authPassword: credentials!.password,
    });
  }
  return {
    env: [`PLIVO_INBOUND_TRUNK_ID=${plivoInbound.trunk_id}`, `LIVEKIT_OUTBOUND_TRUNK_ID_PLIVO=${outbound.sipTrunkId}`],
  };
}

async function main() {
  const [env, sipHost, carrier = "telnyx"] = process.argv.slice(2);
  if (!env || !sipHost?.endsWith(".sip.livekit.cloud") || (carrier !== "telnyx" && carrier !== "plivo")) {
    throw new Error("usage: setup-mate-phone.ts <dev|prod> <project>.sip.livekit.cloud [telnyx|plivo]");
  }
  for (const key of ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]) {
    if (!process.env[key]) throw new Error(`${key} is not set`);
  }
  // dotenv fills in .env, the dev project, whenever the prod keys are not
  // in the environment, and "prod" on the dev project half-makes trunks
  // under the wrong name before LiveKit refuses the inbound one.
  const project = sipHost.replace(/\.sip\.livekit\.cloud$/, "");
  console.log(`Setting up ${env} on ${new URL(process.env.LIVEKIT_URL!).host}, SIP project ${project}`);
  const name = `casuro-mates-${env}`;
  const sip = new SipClient(
    process.env.LIVEKIT_URL!.replace(/^wss:/, "https:"),
    process.env.LIVEKIT_API_KEY,
    process.env.LIVEKIT_API_SECRET,
  );

  const lines = carrier === "plivo" ? await setupPlivo(sip, sipHost, name) : await setupTelnyx(sip, env, sipHost, name);

  // LiveKit: calls in from this carrier, to any of our numbers.
  const inbound = await inboundTrunk(sip, name, carrier === "plivo" ? PLIVO_SIGNALLING : TELNYX_SIGNALLING);

  // LiveKit: every inbound caller gets a room of their own and the agent.
  const rule =
    (await sip.listSipDispatchRule()).find((r) => r.name === name) ??
    (await sip.createSipDispatchRule(
      { type: "individual", roomPrefix: ROOM_PREFIX },
      {
        name,
        trunkIds: [inbound.sipTrunkId],
        roomConfig: new RoomConfiguration({ agents: [new RoomAgentDispatch({ agentName: AGENT_NAME })] }),
      },
    ));

  // The ids are the script's output, one KEY=value per line for the env stores.
  process.stdout.write(
    [
      ...lines.env,
      `LIVEKIT_INBOUND_TRUNK_ID=${inbound.sipTrunkId}`,
      `LIVEKIT_PHONE_DISPATCH_RULE_ID=${rule.sipDispatchRuleId}`,
    ].join("\n") + "\n",
  );
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
