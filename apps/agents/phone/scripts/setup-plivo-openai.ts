// Makes the one outbound trunk OpenAI calls out through at Plivo, over the
// API. It touches no other trunk, and makes nothing when the trunk is already
// there. Not tried on a real account so far. Plivo may offer outbound trunks
// on some of its plans only, so ask them first when the console has none:
//   bun --env-file=<the phone app's .env> scripts/setup-plivo-openai.ts
// Needs PLIVO_AUTH_ID, PLIVO_AUTH_TOKEN, and the login to set,
// PLIVO_OPENAI_SIP_USERNAME and PLIVO_OPENAI_SIP_PASSWORD. Prints the line
// for PLIVO_OPENAI_SIP_URL and never a login.
import { plivoLoginFaults } from "../src/openai-sip/outbound";

export const TRUNK_NAME = "mates-openai-outbound";
const PAGE = 20;

interface PlivoTrunk {
  trunk_id: string;
  name: string;
  trunk_domain?: string;
  secure?: boolean | string;
}
interface PlivoCredential {
  credential_uuid: string;
  name: string;
}
/** One request to the account's Zentrunk API. Throws when Plivo says no. */
export type Zentrunk = (method: "GET" | "POST" | "DELETE", path: string, body?: object) => Promise<unknown>;

async function named<T extends { name: string }>(zentrunk: Zentrunk, path: string): Promise<T | undefined> {
  for (let offset = 0; ; offset += PAGE) {
    const { objects = [] } = (await zentrunk("GET", `${path}?limit=${PAGE}&offset=${offset}`)) as { objects?: T[] };
    const found = objects.find((object) => object.name === TRUNK_NAME);
    if (found || objects.length < PAGE) return found;
  }
}

/** The trunk's address for OpenAI, once the trunk is there and read back as encrypted. */
export async function setupTrunk(zentrunk: Zentrunk, username: string, password: string): Promise<{ url: string; made: boolean }> {
  const faults = plivoLoginFaults(username, password);
  if (faults.length) throw new Error(faults.join("; "));
  const there = await named<PlivoTrunk>(zentrunk, "/Trunk/");
  let id = there?.trunk_id;
  if (!id) {
    if (await named<PlivoCredential>(zentrunk, "/Credential/")) throw new Error(`Plivo has a login named ${TRUNK_NAME} and no trunk for it. Delete that login, then run this again.`);
    const login = (await zentrunk("POST", "/Credential/", { name: TRUNK_NAME, username, password })) as PlivoCredential;
    try {
      id = ((await zentrunk("POST", "/Trunk/", { name: TRUNK_NAME, trunk_direction: "outbound", secure: true, credential_uuid: login.credential_uuid })) as PlivoTrunk).trunk_id;
    } catch (error) {
      // A login with no trunk would stop the next run. But a request that
      // timed out may have made the trunk, which then needs its login.
      const made = await named<PlivoTrunk>(zentrunk, "/Trunk/").catch(() => "unknown");
      if (!made) await zentrunk("DELETE", `/Credential/${login.credential_uuid}/`).catch(() => undefined);
      throw error;
    }
  }
  const told = (await zentrunk("GET", `/Trunk/${id}/`)) as PlivoTrunk & { object?: PlivoTrunk };
  const trunk = told.object ?? told;
  if (String(trunk.secure) !== "true") throw new Error(`Trunk ${id} does not read as secure, and OpenAI calls only over TLS and SRTP.`);
  if (!trunk.trunk_domain) throw new Error(`Trunk ${id} has no trunk_domain.`);
  return { url: `sips:${trunk.trunk_domain}:5061`, made: !there };
}

if (import.meta.main) {
  const { PLIVO_AUTH_ID: id, PLIVO_AUTH_TOKEN: token, PLIVO_OPENAI_SIP_USERNAME: username, PLIVO_OPENAI_SIP_PASSWORD: password } = process.env;
  if (!id || !token) throw new Error("PLIVO_AUTH_ID and PLIVO_AUTH_TOKEN must be set");
  const { url, made } = await setupTrunk(
    async (method, path, body) => {
      const response = await fetch(`https://api.plivo.com/v1/Account/${id}/Zentrunk${path}`, {
        method,
        headers: { Authorization: `Basic ${btoa(`${id}:${token}`)}`, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await response.text();
      // The path only: what was sent holds the login.
      if (!response.ok) throw new Error(`Plivo ${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : {};
    },
    username?.trim() ?? "",
    password?.trim() ?? "",
  );
  console.log(made ? "Made, with encryption on. Add this line to the same .env:" : "The trunk was already there, and its login was not changed. Its address:");
  console.log(`PLIVO_OPENAI_SIP_URL=${url}`);
}
