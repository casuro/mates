import { readdirSync } from "node:fs";
import { join } from "node:path";
import { backend } from "./events-reads-db.mjs";
import schema from "../apps/web/convex/schema.ts";

// A server with people on it, each with rows of their own in every table,
// written from the schema: each string in them says whose it is, so what one
// person is shown of another can be read off any answer. And every public
// function, with arguments written from its validators.

const CONVEX = join(import.meta.dir, "../apps/web/convex");
const NOW = Date.now();
export const VARIANTS = 4;
export const ORG = "organizations:one";
export const PEOPLE = ["boss", "alice", "bob", "carol"];

/** What a string of theirs holds. No other string in the world does. */
export const MARK = (person) => `${person}-private`;
export const marksIn = (value) => {
  const text = JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? String(v) : v instanceof ArrayBuffer ? "bytes" : v)) ?? "";
  // What was in the question may come back in the answer.
  const said = text.toLowerCase().replace(/[a-z]+-private-args-\w+-\d/g, "");
  return PEOPLE.filter((person) => said.includes(MARK(person)));
};

const idOf = (table, person, variant) =>
  table === "users" ? `users:${person}` : table === "organizations" ? ORG : table === "memberships" ? `memberships:${person}` : `${table}:${person}${variant}`;

/** Times that say something is over: left out, so that a row is a live one. */
const OVER = /^(deleted|archived|revoked|ended|removed|hidden|closed|finished|completed|canceled|cancelled|suspended|failed|disconnected|dismissed|answered|settled|expired|stopped|resolved|decided|released|disabled|undone|forgotten|purged)/i;

/** Arguments that must be one of a few, or of a form, to get past the door. */
const GIVEN = {
  pluginId: "github", scope: "github", pin: "4711", sha: "a".repeat(40), commit: "a".repeat(40), head: "a".repeat(40), color: "blue",
  localTime: "2026-12-29T10:00", state: "s".repeat(22), slug: "my-notes", host: "github.com", timezone: "Europe/Amsterdam", playbookId: "notes",
  // Something to look for that is in everything private.
  query: "private", search: "private", q: "private",
};

const stringOf = (key, person, variant, table) => {
  const mark = MARK(person);
  if (PRINCIPAL.test(key)) return variant % 2 ? `casuro:${ORG}:agent:${idOf("mates", person, variant)}` : `casuro:${ORG}:user:users:${person}`;
  // A mate's own conversation goes by the mate's id.
  if (key === "conversationId") return idOf("mates", person, variant);
  if (table === "args" && GIVEN[key]) return GIVEN[key];
  if (/email/i.test(key)) return `${mark}@example.com`;
  if (/url|website|issuer|resource|endpoint|authorizationServer/i.test(key)) return `https://${mark}.example.com/${key}`;
  if (/json$/i.test(key)) return JSON.stringify({ [key]: mark });
  return `${mark}-${table}-${key}-${variant}`;
};

/** A value a validator takes, as `person`'s. */
export function valueOf(json, { person, variant, key = "", table = "" }) {
  const next = (inner, name = key) => valueOf(inner, { person, variant, key: name, table });
  switch (json.type) {
    case "id":
      return idOf(json.tableName, person, variant);
    case "string":
      return stringOf(key, person, variant, table);
    case "number":
      return /^(expires|until|due|next|run|renew)/i.test(key) || /(until|expiresAt)$/i.test(key) ? NOW + 3_600_000 : /At$|time/i.test(key) ? NOW - 60_000 : 1;
    case "bigint":
      return 1n;
    case "boolean":
      return variant % 2 === 0;
    case "null":
      return null;
    case "bytes":
      return new ArrayBuffer(1);
    case "literal":
      return json.value;
    case "any":
      return { said: stringOf(key, person, variant, table) };
    case "array":
      return [next(json.value)];
    case "record":
      return { [json.keys.type === "id" ? next(json.keys) : "one"]: next(json.values.fieldType) };
    case "union": {
      const kinds = json.value.filter(({ type }) => type !== "null");
      return kinds.length ? next(kinds[variant % kinds.length]) : null;
    }
    case "object":
      return Object.fromEntries(
        Object.entries(json.value).flatMap(([name, { fieldType, optional }]) => (optional && OVER.test(name) ? [] : [[name, next(fieldType, name)]])),
      );
    default:
      throw new Error(`A validator of an unknown type: ${json.type}`);
  }
}

/** What makes a row private to its person, where the schema's own values would share it. */
const PRIVATE = {
  mates: () => ({ discoverable: "owner" }),
  // A public channel is everybody's to find.
  mateChannels: (_person, variant) => ({ type: variant % 2 ? "direct" : "private" }),
  // Of an avatar a mate wears, the pictures are everybody's.
  mateAvatars: () => ({ usedAt: undefined }),
  // The first is their Inbox, the rest projects of their own.
  mateProjects: (_person, variant) => ({ isDefault: undefined, ...(variant ? { inboxOf: undefined } : {}) }),
  storage: (person, variant) => ({ ownerId: person === "boss" ? "owner" : person, organizationId: ORG, storageId: idOf("_storage", person, variant) }),
};
/** Fields that name a principal of a channel (convex/lib/mateChannels.ts). */
const PRINCIPAL = /^(principalId|senderId|askerId|chargeTo|targetId|createdBy)$/;

let seed;
function seeded() {
  if (seed) return seed;
  seed = {};
  for (const [table, definition] of Object.entries(schema.tables)) {
    const json = definition.validator.json;
    seed[table] = [];
    if (["users", "memberships", "organizations", "serverSettings"].includes(table)) continue;
    for (const person of PEOPLE)
      for (let variant = 0; variant < VARIANTS; variant++)
        seed[table].push({ ...valueOf(json, { person, variant, table }), ...PRIVATE[table]?.(person, variant), _id: idOf(table, person, variant), _creationTime: NOW - 60_000 + variant });
  }
  seed._storage = PEOPLE.flatMap((person) => Array.from({ length: VARIANTS }, (_, variant) => ({ _id: idOf("_storage", person, variant), _creationTime: NOW, size: 1, contentType: "image/png" })));
  seed.organizations = [{ _id: ORG, name: "The server", plan: "free", syncedAt: NOW }];
  seed.serverSettings = [{ _id: "serverSettings:one", organizationId: ORG, way: "password" }];
  seed.users = PEOPLE.map((person) => ({ _id: `users:${person}`, clerkId: person === "boss" ? "owner" : person, email: `${MARK(person)}@example.com`, firstName: person, syncedAt: NOW, aiConsentAt: NOW }));
  seed.memberships = PEOPLE.map((person) => ({
    _id: `memberships:${person}`, orgId: ORG, userId: `users:${person}`, role: person === "boss" ? "owner" : "member", status: person === "carol" ? "disabled" : "active", createdAt: NOW, invitedByUserId: "users:boss",
  }));
  return seed;
}

/** What the server is set up with, for the functions that ask. */
export const SERVER = {
  FLUE_AGENT_SECRET: "the servers own", SERVER_TOKEN_KEY: "a key", MICRO_APPS_ORGS: "*", MICRO_APPS_GATEWAY_SECRET: "gateway", APPS_DOMAIN: "apps.example.com",
  OPENAI_API_KEY: "openai", TELEGRAM_BOT_USERNAME: "a_bot", AI_KEY_ENC_SECRET: "a".repeat(64), FLUE_MATE_URL: "https://flue.example.com",
};

/** Every public function there is, by its address. */
export async function publicFunctions() {
  const found = new Map();
  for (const file of readdirSync(CONVEX, { recursive: true }).sort((a, b) => /index\.ts$/.test(a) - /index\.ts$/.test(b) || (a < b ? -1 : 1))) {
    if (!/\.tsx?$/.test(file) || file.startsWith("_generated") || /\.config\.ts$/.test(file) || file === "schema.ts" || file === "crons.ts") continue;
    const module = await import(join(CONVEX, file));
    for (const [name, fn] of Object.entries(module)) {
      // The same function under a second name (index.ts files) is asked once.
      if (!fn?.isPublic || typeof fn.exportArgs !== "function" || [...found.values()].some((known) => known.fn === fn)) continue;
      found.set(`${file.replace(/\.tsx?$/, "")}:${name}`, { fn, args: JSON.parse(fn.exportArgs()), kind: fn.isQuery ? "query" : fn.isMutation ? "mutation" : "action" });
    }
  }
  return found;
}

/** What only its holder has: Bob does not know Alice's, nor the server's. */
const SECRET = /^(secret|token|session|sessionToken|code|key|apiKey|password|oneTime|current|codeVerifier|challenge|verifier)$/;

/**
 * The arguments to try as `caller`: all of them `other`'s; and, where there
 * are several, one of them `other`'s at a time with the rest the caller's.
 */
export function argumentsFor(json, { caller, other, variant }) {
  if (json.type !== "object") return [{}];
  const fields = Object.entries(json.value);
  const write = (theirs) =>
    Object.fromEntries(
      fields.map(([name, { fieldType }]) => [name, valueOf(fieldType, { person: theirs(name) && !SECRET.test(name) ? other : caller, variant, key: name, table: "args" })]),
    );
  const naming = fields.filter(([name, { fieldType }]) => !SECRET.test(name) && name !== "organizationId" && name !== "orgId" && /"(id|string)"/.test(JSON.stringify(fieldType))).map(([name]) => name);
  const least = (args) => Object.fromEntries(Object.entries(args).filter(([name]) => !json.value[name].optional));
  const all = write(() => true);
  return [all, least(all), ...(naming.length > 1 ? naming.map((one) => write((name) => name === one)) : [])];
}

const copy = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.map((row) => ({ ...row }))]));

/** Calls functions one after another, each on the world as it was. */
export function callsOn() {
  let caller = null;
  let writes = [];
  let sent = [];
  let b = null;
  /** The address of a file says whose it is, as their words do. */
  const storage = {
    getUrl: async (id) => (id ? `https://files.example.com/${id}/${PEOPLE.filter((person) => String(id).includes(person)).map(MARK)}` : null),
    generateUploadUrl: async () => "https://files.example.com/upload",
    get: async () => null,
    store: async () => "_storage:new0",
    delete: async (id) => void writes.push({ op: "delete", id, table: "_storage" }),
  };
  const fresh = () => {
    b = backend(copy(seeded()), {
      identity: () => caller && { subject: caller === "boss" ? "owner" : caller, email: `${MARK(caller)}@example.com`, emailVerified: true },
      storage,
      onWrite: (op, what) => writes.push({ op, id: what.row?._id ?? null, table: what.table ?? what.row?._id.split(":")[0], before: what.row && { ...what.row }, value: what.value }),
    });
  };
  fresh();
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url?.url ?? url), headers: init?.headers, body: typeof init?.body === "string" ? init.body : undefined });
    throw new Error("There is no network here");
  };
  let linked = true;
  /** `seat: false`: the caller's row lost its sign-in, as when they are removed. */
  return async ({ fn, kind }, args, as, { seat = true } = {}) => {
    caller = as;
    if (writes.length || linked !== seat) fresh();
    linked = seat;
    for (const row of seat ? [] : b.tables.users) if (row.clerkId === as) delete row.clerkId;
    writes = [];
    sent = [];
    const before = b.scheduled.length;
    let answer, error;
    try {
      answer = await fn._handler(kind === "action" ? b.action : b.execution(), structuredClone(args));
    } catch (cause) {
      error = cause;
    }
    const scheduled = b.scheduled.splice(before);
    return { answer, error, writes: [...writes], sent, scheduled };
  };
}
