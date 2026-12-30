import { PRODUCT_NAME } from "@/lib/site";

// Naming a mate in an MCP tool call (docs/mcp-server.md): the caller writes
// "Chief of Staff", not an id. Kept free of server imports so the rules
// are tested directly (tests/mcp-mates.test.mjs).

export interface McpMate {
  mateId: string;
  name: string;
  accountId: string;
  accountName: string;
  about: string;
  lastMessageAt: number | null;
}

export type MateMatch = { ok: true; mate: McpMate } | { ok: false; error: string };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const named = (mate: McpMate) => `${mate.name} (${mate.accountName})`;

/**
 * The one mate a name means: an exact id, or a name matched without regard
 * to case, narrowed by account when given. None, or more than one, is an
 * error that names the candidates so the model can ask or retry.
 */
export function matchMate(mates: McpMate[], wanted: string, account?: string): MateMatch {
  if (mates.length === 0) return { ok: false, error: `You have no mates yet. Make one in ${PRODUCT_NAME} first.` };
  const byId = mates.find((mate) => mate.mateId === wanted.trim());
  if (byId) return { ok: true, mate: byId };

  const inAccount = account?.trim() ? mates.filter((mate) => same(mate.accountName, account)) : mates;
  if (inAccount.length === 0) {
    const accounts = [...new Set(mates.map((mate) => mate.accountName))];
    return { ok: false, error: `No account named "${account}". Your accounts: ${accounts.join(", ")}.` };
  }
  const found = inAccount.filter((mate) => same(mate.name, wanted));
  if (found.length === 1) return { ok: true, mate: found[0] };
  if (found.length > 1) {
    return {
      ok: false,
      error: `${found.length} mates are named "${wanted}": ${found.map(named).join(", ")}. Say which account with \`account\`.`,
    };
  }
  return { ok: false, error: `No mate named "${wanted}". Your mates: ${inAccount.map(named).join(", ")}.` };
}
