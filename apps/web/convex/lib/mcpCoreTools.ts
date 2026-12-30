// The tools each plugin's MCP server shows a mate by default, by the
// server's own tool names. Convex reads them as a mate's
// abilities in a channel. Pure.
// The twin of apps/agents/flue/src/mcp-core-tools.ts, which holds the same code below
// this note: each app's image is built from its own folder alone, so neither
// can import the other's. tests/mcp-core-tools-twin.test.mjs compares them.

/**
 * The tools each plugin's MCP server always shows the model, by the
 * server's own tool names, in order. A plugin not listed here shows
 * everything its server lists. A name the server no longer lists is skipped
 * with an alert, never an error, so a renamed tool costs that tool and not
 * the plugin.
 */
export const CORE_MCP_TOOLS: Record<string, readonly string[]> = {
  // Find, read and write pages and databases, discuss them, and the
  // one-shot reads weak models otherwise fake (the account, teamspaces,
  // favorites). Left out: agents and sessions, Notion Calendar (the
  // calendar plugin covers it), skills, deletes, views, folders, file
  // transfer and the upsell cards.
  notion: [
    "notion-search",
    "notion-fetch",
    "notion-create-pages",
    "notion-update-page",
    "notion-move-pages",
    "notion-duplicate-page",
    "notion-query-data-sources",
    "notion-create-database",
    "notion-update-data-source",
    "notion-query-meeting-notes",
    "notion-list-recent-pages",
    "notion-get-users",
    "notion-create-comment",
    "notion-get-comments",
    "notion-get-self",
    "notion-get-teams",
    "notion-list-favorite-pages",
  ],
  // Find and read designs, make one (from a prompt, a URL or a blank
  // type), export it, upload an asset, comment, and find brand kits and
  // folders. Left out: the step-by-step editing transaction, brand
  // templates, folder changes, image generation jobs and the help and
  // tracking tools.
  canva: [
    "search-designs",
    "list-folder-items",
    "get-design",
    "get-design-content",
    "create-design",
    "get-create-design-async-job",
    "generate-design",
    "create-design-from-candidate",
    "import-design-from-url",
    "export-design",
    "get-export-formats",
    "upload-asset-from-url",
    "comment-on-design",
    "list-comments",
    "reply-to-comment",
    "list-brand-kits",
    "search-folders",
  ],
  // Google's Gmail MCP server: find
  // and read threads, messages and drafts, write a draft, and work
  // labels. Left out: trash and spam (they need the modify scope, which
  // is never asked for, and are the owner's to do), the per-message
  // label pair update_message_labels covers, and creating labels.
  gmail: [
    "search_threads",
    "get_thread",
    "get_message",
    "create_draft",
    "list_drafts",
    "get_draft",
    "list_labels",
    "label_thread",
    "unlabel_thread",
    "update_message_labels",
  ],
  // Google's Calendar MCP server: read calendars and events, find a slot,
  // and create, change or answer an event. Left out: delete_event, which
  // stays behind call_tool and the owner's explicit yes.
  "google-calendar": [
    "list_calendars",
    "list_events",
    "search_events",
    "get_event",
    "suggest_time",
    "create_event",
    "update_event",
    "respond_to_event",
  ],
};

/**
 * A server's listing intersected with a plugin's core list: the core tools
 * the server has, in core-list order, and the core names it does not. A
 * plugin without a core list keeps the listing as it is.
 */
export function selectCoreTools<T extends { name: string }>(
  pluginId: string,
  listed: T[],
): { kept: T[]; missing: string[] } {
  const core = CORE_MCP_TOOLS[pluginId];
  if (!core) return { kept: listed, missing: [] };
  const byName = new Map(listed.map((tool) => [tool.name, tool]));
  return {
    kept: core.flatMap((name) => byName.get(name) ?? []),
    missing: core.filter((name) => !byName.has(name)),
  };
}

