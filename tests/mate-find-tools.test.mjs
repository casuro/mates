import { expect, test } from "bun:test";
import {
  CORE_MCP_TOOLS,
  checkArgs,
  describeFound,
  describeNoMatch,
  findTools,
  isDiscoverable,
} from "../apps/agents/flue/src/mate-tools.ts";

// A mate mounts each plugin's core tools; the rest of what a server lists
// is found with find_tools and run with call_tool, so the tools the model is
// sent never change (apps/agents/flue/src/mate-tools.ts).

const listed = (name, description, properties = {}, required = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required },
});
const core = (plugin) => CORE_MCP_TOOLS[plugin].map((name) => listed(name, `${name.replace(/-/g, " ")}.`));

const notion = [
  ...core("notion").filter((t) => !["notion-get-self", "notion-get-teams"].includes(t.name)),
  listed("notion-get-groups", "Retrieves permission groups in the current workspace that you can see.", { query: { type: "string" } }),
  listed("notion-list-page-backlinks", "List the pages that link to or mention a Notion page (backlinks).", {
    page_id: { type: "string", description: "The page to list backlinks for" },
  }, ["page_id"]),
  listed("notion-get-self", "Get the current Notion connection's workspace and authenticated user."),
  listed("notion-get-teams", "Retrieves a list of teams (teamspaces) in the current workspace.", { query: { type: "string" } }),
  listed("notion-calendar-create-events", "Create one or more events on writable calendars.", {
    timeZone: { type: "string" },
    events: { type: "array", items: { type: "object" } },
  }, ["timeZone", "events"]),
  listed("notion-calendar-list-events", "List the user's events across connected calendars within a time range.", {
    timeMin: { type: "string" },
    timeMax: { type: "string" },
  }, ["timeMin", "timeMax"]),
  listed("notion-set-comment-reaction", "Add or remove your emoji reaction on a comment.", {
    comment_id: { type: "string" },
    emoji: { type: "string" },
    reacted: { type: "boolean" },
  }, ["comment_id", "emoji", "reacted"]),
];
const canva = [
  ...core("canva"),
  listed("search-brand-templates", "Find or browse the user's Canva Brand Templates: reusable, on-brand layouts.", { query: { type: "string" } }),
  listed("get-presenter-notes", "Get presenter notes from an existing Canva presentation for read-only use.", {
    design_id: { type: "string" },
  }, ["design_id"]),
];
const listings = new Map([["notion", notion], ["canva", canva]]);
const shownOnly = { exclude: (name) => !isDiscoverable(name) };
const top = (query, options = shownOnly) => findTools(listings, query, options)[0]?.name;

test("find_tools finds the tool a task needs, in the owner's words too", () => {
  expect(top("list permission groups")).toBe("mcp__notion__notion-get-groups");
  expect(top("which pages link to my roadmap page")).toBe("mcp__notion__notion-list-page-backlinks");
  expect(top("find my canva brand templates")).toBe("mcp__canva__search-brand-templates");
  expect(top("speaker notes of my slides")).toBe("mcp__canva__get-presenter-notes");
  expect(top("react with an emoji")).toBe("mcp__notion__notion-set-comment-reaction");
  // Nothing in "schedule a meeting" is in the tool's own words.
  expect(findTools(listings, "schedule a meeting", shownOnly).map((t) => t.name)).toContain("mcp__notion__notion-calendar-create-events");
  // A tool's own name finds it first.
  expect(top("notion-calendar-list-events")).toBe("mcp__notion__notion-calendar-list-events");
});

test("find_tools offers only tools the model does not already have", () => {
  // Core tools are always shown, so "search" never offers notion-search.
  for (const found of findTools(listings, "search comments pages designs", { ...shownOnly, limit: 50 })) {
    expect(isDiscoverable(found.name)).toBe(true);
  }
});

test("no match names what can be searched", () => {
  expect(findTools(listings, "xyzzy frobnicate", shownOnly)).toEqual([]);
  const answer = describeNoMatch(listings, "xyzzy frobnicate");
  expect(answer).toContain(`notion (${notion.length} tools)`);
  expect(answer).toContain(`canva (${canva.length} tools)`);
});

test("a server listed again is searched as listed now", () => {
  const renamed = new Map([["notion", [...notion.filter((t) => t.name !== "notion-get-groups"), listed("notion-list-groups", "Lists permission groups.")]]]);
  expect(findTools(renamed, "list permission groups", shownOnly)[0].name).toBe("mcp__notion__notion-list-groups");
});

test("a result names the tool, its arguments, and how to run it", () => {
  const answer = describeFound(findTools(listings, "backlinks", shownOnly));
  expect(answer).toContain("- mcp__notion__notion-list-page-backlinks (notion) - List the pages that link to or mention a Notion page (backlinks). Arguments: page_id: string.");
  expect(answer).toContain("call_tool({ plugin, name, args })");
});

test("tools on a core list are never offered, and duplicates on it never happen", () => {
  expect(findTools(listings, "who am i signed in as in notion", shownOnly).map((t) => t.name)).not.toContain("mcp__notion__notion-get-self");
  for (const names of Object.values(CORE_MCP_TOOLS)) expect(new Set(names).size).toBe(names.length);
});

test("call_tool checks arguments against the listed schema and answers with it", () => {
  const reaction = notion.find((t) => t.name === "notion-set-comment-reaction");
  const bad = checkArgs(reaction, { comment_id: "c1", emoji: "👍" });
  expect(bad.ok).toBe(false);
  expect(bad.error).toContain("reacted");
  expect(bad.error).toContain('"required":["comment_id","emoji","reacted"]');
  const good = checkArgs(reaction, { comment_id: "c1", emoji: "👍", reacted: true });
  expect(good).toEqual({ ok: true, args: { comment_id: "c1", emoji: "👍", reacted: true } });
});
