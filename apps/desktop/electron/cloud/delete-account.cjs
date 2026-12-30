// Deleting the person's own Mates Cloud account (Settings > General). The server decides what goes and whether it may (apps/web/convex/core/users/deletion.ts):
// it refuses while an organization that would go has a paid plan, or while the person is the only owner of one others are in. The sign-in itself stays
// with Clerk.

const WAIT = 60_000;
const UNKNOWN = "Your account may not be deleted yet. Check your connection and try again.";

/**
 *   check   () => the server's own word on it: { blocked, removes: [{ name }], leaves: [name] }
 *   token   () => a token of the sign-in, or null
 *   gone    () => the account is deleted: nothing of it stays on this Mac
 */
function createAccountDeletion({ appUrl, check, token, gone, fetch = globalThis.fetch }) {
  return {
    /** What would go, or why it cannot be deleted yet. */
    async look() {
      const { blocked, removes, leaves } = await check();
      return { blocked: blocked ?? null, removes: removes.map((o) => o.name), leaves };
    },
    async remove() {
      let res, said;
      try {
        const jwt = await token();
        if (!jwt) throw Object.assign(new Error("Sign in again to delete your account."), { plain: true });
        res = await fetch(`${appUrl()}/api/account/delete`, { method: "POST", headers: { Authorization: `Bearer ${jwt}` }, signal: AbortSignal.timeout(WAIT) });
        said = await res.json().catch(() => null);
      } catch (e) { throw e.plain ? e : new Error(UNKNOWN); }
      // Only the server's own yes counts: a page of a network in between is a 200 as well.
      if (!res.ok || said?.ok !== true) throw new Error(typeof said?.error === "string" ? said.error : UNKNOWN);
      await gone();
    },
  };
}

module.exports = { createAccountDeletion };
