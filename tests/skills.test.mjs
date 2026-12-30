import { expect, test } from "bun:test";
import {
  archiveSkill,
  createSkill,
  library,
  mateSkillDefinitions,
  setSkillEnabled,
  updateSkill,
} from "../apps/web/convex/skills.ts";
import { BUILTIN_SKILLS, parseSkillFile, skillFile, skillSlug } from "../apps/web/convex/lib/skills.ts";

// The skills library: Casuro's built-ins plus an organization's own, each
// provisioned to mates and enabled or not; and skills as SKILL.md files.

class MemoryDb {
  constructor(rows = {}) {
    this.rows = Object.fromEntries(
      Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]),
    );
    this.next = 0;
  }

  async get(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id) ?? null;
  }

  normalizeId(table, id) {
    return id.startsWith(`${table}:`) ? id : null;
  }

  async patch(id, value) {
    const row = await this.get(id);
    if (!row) throw new Error(`Missing row: ${id}`);
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) delete row[key];
      else row[key] = v;
    }
  }

  async insert(table, value) {
    const row = { _id: `${table}:${++this.next}`, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }

  query(table) {
    const filters = [];
    const result = () =>
      (this.rows[table] ?? []).filter((row) => filters.every(([field, value]) => row[field] === value));
    const terminal = {
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
      collect: async () => result(),
    };
    return {
      ...terminal,
      withIndex: (_name, build) => {
        const q = { eq: (field, value) => (filters.push([field, value]), q) };
        build?.(q);
        return terminal;
      },
    };
  }
}

const owner = { _id: "users:owner", clerkId: "clerk-owner" };
const member = { _id: "users:member", clerkId: "clerk-member" };
const outsider = { _id: "users:outsider", clerkId: "clerk-outsider" };
const org = { _id: "organizations:team", name: "Team" };
const other = { _id: "organizations:other", name: "Other" };

function context(as = owner, db) {
  return {
    auth: { getUserIdentity: async () => ({ subject: as.clerkId }) },
    db:
      db ??
      new MemoryDb({
        users: [owner, member, outsider],
        organizations: [org, other],
        memberships: [
          { _id: "memberships:1", orgId: org._id, userId: owner._id, role: "owner", status: "active" },
          { _id: "memberships:2", orgId: org._id, userId: member._id, role: "member", status: "active" },
          { _id: "memberships:3", orgId: other._id, userId: outsider._id, role: "owner", status: "active" },
        ],
      }),
  };
}

const draft = {
  title: "Our support tone",
  description: "How our support team writes to customers. Use when writing to a customer.",
  instructions: "# Tone\n\nWarm, short, never blame the customer.",
  targets: ["mate"],
};

const mateNames = async (ctx) => (await mateSkillDefinitions(ctx, org._id)).map((s) => s.name);

test("mates load the enabled skills provisioned to them", async () => {
  const ctx = context();
  expect(await mateNames(ctx)).toEqual([]);

  await createSkill._handler(ctx, { organizationId: org._id, ...draft });
  await createSkill._handler(ctx, { organizationId: org._id, ...draft, title: "Calendar etiquette" });

  expect(await mateNames(ctx)).toEqual(["calendar-etiquette", "our-support-tone"]);
  const [tone] = (await mateSkillDefinitions(ctx, org._id)).filter((s) => s.name === "our-support-tone");
  expect(tone).toEqual({ name: "our-support-tone", description: draft.description, instructions: draft.instructions });
});

test("disabling a skill takes it from every mate; enabling brings it back", async () => {
  const ctx = context();
  const ref = await createSkill._handler(ctx, { organizationId: org._id, ...draft });
  await setSkillEnabled._handler(ctx, { organizationId: org._id, ref, enabled: false });
  expect(await mateNames(ctx)).toEqual([]);

  await setSkillEnabled._handler(ctx, { organizationId: org._id, ref, enabled: true });
  expect(await mateNames(ctx)).toEqual(["our-support-tone"]);
});

test("another organization's skill cannot be switched", async () => {
  const db = context().db;
  const theirs = await createSkill._handler(context(outsider, db), { organizationId: other._id, ...draft });
  await expect(
    setSkillEnabled._handler(context(owner, db), { organizationId: org._id, ref: theirs, enabled: false }),
  ).rejects.toThrow("Skill not found");
});

test("editing reaches the agents; archiving drops the skill everywhere", async () => {
  const ctx = context();
  const ref = await createSkill._handler(ctx, { organizationId: org._id, ...draft });
  const skillId = ref.slice("custom:".length);
  await updateSkill._handler(ctx, { skillId, ...draft, title: "Support voice", instructions: "Be brief." });
  const [def] = await mateSkillDefinitions(ctx, org._id);
  expect(def).toMatchObject({ name: "support-voice", instructions: "Be brief." });

  await archiveSkill._handler(ctx, { skillId });
  expect(await mateNames(ctx)).toEqual([]);
  expect((await library._handler(ctx, { organizationId: org._id })).skills.map((s) => s.ref)).not.toContain(ref);
});

test("only owners and admins write the library; members read it", async () => {
  const db = context().db;
  const ref = await createSkill._handler(context(owner, db), { organizationId: org._id, ...draft });
  const asMember = context(member, db);
  await expect(createSkill._handler(asMember, { organizationId: org._id, ...draft })).rejects.toThrow(
    "Only owners and admins",
  );
  await expect(setSkillEnabled._handler(asMember, { organizationId: org._id, ref, enabled: false })).rejects.toThrow(
    "Only owners and admins",
  );
  expect((await library._handler(asMember, { organizationId: org._id })).canEdit).toBe(false);
  await expect(library._handler(context(outsider, db), { organizationId: org._id })).rejects.toThrow();
});

test("names stay unique and never take a mate plugin's", async () => {
  const ctx = context();
  await createSkill._handler(ctx, { organizationId: org._id, ...draft });
  await expect(
    createSkill._handler(ctx, { organizationId: org._id, ...draft, title: "our SUPPORT tone!" }),
  ).rejects.toThrow("already a skill called Our support tone");
  for (const title of ["Gmail", "Google Calendar"]) {
    await expect(createSkill._handler(ctx, { organizationId: org._id, ...draft, title })).rejects.toThrow(
      "name of a Mates skill",
    );
  }
  await expect(createSkill._handler(ctx, { organizationId: org._id, ...draft, targets: [] })).rejects.toThrow(
    "Choose who the skill is for",
  );
  await expect(
    createSkill._handler(ctx, { organizationId: org._id, ...draft, targets: ["builder"] }),
  ).rejects.toThrow("Choose who the skill is for");
});

test("a skill's name is what the agent runtime accepts", () => {
  for (const title of ["Our support tone", "  --Crème brûlée & SQL--  ", "a".repeat(80), "API v2 / docs"]) {
    const slug = skillSlug(title);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slug.length).toBeLessThanOrEqual(64);
  }
  for (const s of BUILTIN_SKILLS) expect(s.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test("a skill round-trips through SKILL.md", () => {
  const skill = { ...draft, description: "Use when: writing to a customer, or a #hashtag." };
  const text = skillFile(skill);
  expect(text.startsWith("---\nname: our-support-tone\n")).toBe(true);
  expect(parseSkillFile(text)).toEqual({
    title: skill.title,
    description: skill.description,
    instructions: skill.instructions,
    targets: ["mate"],
  });
});

test("any Agent Skills file imports: title from its name, no front matter means all body", () => {
  expect(
    parseSkillFile("---\nname: triage-tickets\ndescription: How to triage.\nlicense: MIT\n---\n# Triage\n\nBy impact."),
  ).toEqual({ title: "Triage tickets", description: "How to triage.", instructions: "# Triage\n\nBy impact." });
  expect(parseSkillFile("# Just notes\n\nNo front matter.")).toEqual({
    title: "",
    description: "",
    instructions: "# Just notes\n\nNo front matter.",
  });
  expect(() => parseSkillFile("---\nname: [oops\n---\nbody")).toThrow("not valid YAML");
});
