import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAction, useQueries, useQuery } from "convex/react";
import { personNow, usePerson } from "./auth";
import { api, type Doc, type Id } from "./convex";
import { readAccountId, writeAccountId } from "./account-store";

// Who is signed in and which account they are in, the way the web app
// settles it (authenticated-wrapper.tsx, account-onboarding.tsx): sync the
// signed-in person into Convex, list their accounts, and hold one selected. A
// person with none makes the organization everybody starts with on the
// welcome screen ((app)/_layout.tsx), as a sign-up gets one on the web.

type Account = Doc<"organizations">;

type Session =
  | { status: "loading" }
  /** The first sync of a new person failed, so there is no one to list accounts for. */
  | { status: "sync_failed"; retry(): void }
  | { status: "no_account" }
  | {
      status: "ready";
      /** The signed-in person's own record. */
      user: Doc<"users">;
      account: Account;
      /** Every account the person belongs to, organizations first. */
      accounts: Account[];
      /** Those they cannot use yet: a membership that is not active. */
      unavailable: ReadonlySet<string>;
      selectAccount(accountId: Id<"organizations">): void;
    };

const SessionContext = createContext<Session>({ status: "loading" });

export function useSession(): Session {
  return useContext(SessionContext);
}

/** The account every screen under the session works in. */
export function useAccount(): Account {
  const session = useSession();
  if (session.status !== "ready") throw new Error("useAccount needs a ready session");
  return session.account;
}

/** What kind of account an organisation row is, in a word: there is one kind. */
export function accountKind(): string {
  return "Organization";
}

function useUserSync(): { synced: boolean; retry(): void } {
  const user = usePerson();
  const syncUser = useAction(api.core.users.main.syncUserFromClerk);
  const [syncedId, setSyncedId] = useState<string | null>(null);
  const userId = user?.id;
  useEffect(() => {
    if (!user || syncedId === user.id) return;
    let stale = false;
    const done = () => {
      if (!stale) setSyncedId(user.id);
    };
    // A failed sync still lets a returning user in: their record exists.
    // The names are written as they are given, so they are asked for anew.
    void personNow()
      .then((now) =>
        now?.id === user.id
          ? syncUser({
              clerkId: now.id,
              email: now.email,
              firstName: now.firstName,
              lastName: now.lastName,
              imageUrl: now.imageUrl,
            })
          : undefined,
      )
      .then(done, done);
    return () => {
      stale = true;
    };
    // Keyed on the user's id: the user object changes identity on every
    // refresh, and one sync per sign-in is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, syncedId, syncUser]);
  const retry = useCallback(() => setSyncedId(null), []);
  return { synced: Boolean(userId) && syncedId === userId, retry };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const user = usePerson();
  const { synced, retry } = useUserSync();
  // The account asked for: the device's saved choice until the person
  // picks another. undefined until the saved choice has been read.
  const [wantedId, setWantedId] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    void readAccountId().then(setWantedId);
  }, []);

  const userDoc = useQuery(api.core.users.main.getUser, synced && user ? { clerkId: user.id } : "skip");
  const listed = useQuery(
    api.core.organizations.index.listForUser,
    userDoc?._id ? { userId: userDoc._id } : "skip",
  );

  const accounts = useMemo(
    () => (listed ?? []).filter((account): account is Account => account !== null),
    [listed],
  );

  // listForUser returns every membership, invited and ATS-synced ones
  // included; getSelectedAccount is what says an account may be used. Each
  // is asked, so the account in use is derived, never guessed and retried.
  const checks = useMemo(
    () =>
      Object.fromEntries(
        accounts.map((account) => [
          account._id,
          { query: api.core.organizations.utils.getSelectedAccount, args: { accountId: account._id } },
        ]),
      ),
    [accounts],
  );
  const checked: Record<string, Account | null | undefined | Error> = useQueries(checks);

  const selectAccount = useCallback((accountId: Id<"organizations">) => {
    setWantedId(accountId);
    void writeAccountId(accountId);
  }, []);

  const session = useMemo<Session>(() => {
    // Synced, and still nobody: the sync failed for a person it would have made.
    if (userDoc === null) return { status: "sync_failed", retry };
    if (wantedId === undefined || listed === undefined) return { status: "loading" };
    if (accounts.some((account) => checked[account._id] === undefined)) return { status: "loading" };
    const usable = accounts.filter((account) => {
      const result = checked[account._id];
      return result !== null && !(result instanceof Error);
    });
    const account = usable.find((a) => a._id === wantedId) ?? usable[0];
    if (!account) return { status: "no_account" };
    const unavailable = new Set(accounts.filter((a) => !usable.includes(a)).map((a) => a._id as string));
    if (!userDoc) return { status: "loading" };
    return { status: "ready", user: userDoc, account, accounts, unavailable, selectAccount };
  }, [accounts, checked, listed, retry, selectAccount, userDoc, wantedId]);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
