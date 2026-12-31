"use client";

import { Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from "react";

// What this app uses of "@clerk/nextjs" in the browser, for the edition with
// its own accounts (tsconfig.edition.json sends the import here).
// The session is a cookie no script can read; what is kept here is who is
// signed in and the token for Convex.

type Answer = { token: string; expiresAt: number; user: { id: string; firstName: string; lastName?: string; email: string } };
export type OwnerUser = {
  id: string;
  firstName: string;
  lastName: string | null;
  fullName: string;
  username: string | null;
  imageUrl: string | undefined;
  primaryEmailAddress: { emailAddress: string };
};
type SignOutOptions = { redirectUrl?: string };
type TokenOptions = { template?: string; skipCache?: boolean };

const ADDRESS = "/api/session";
const SOON_MS = 60_000;

const userOf = ({ id, firstName, lastName, email }: Answer["user"]): OwnerUser => ({
  id,
  firstName,
  lastName: lastName ?? null,
  fullName: [firstName, lastName].filter(Boolean).join(" "),
  username: null,
  imageUrl: undefined,
  primaryEmailAddress: { emailAddress: email },
});

const same = (was: OwnerUser | null, now: Answer["user"] | undefined) =>
  was?.id === now?.id && (!was || !now || (was.fullName === userOf(now).fullName && was.primaryEmailAddress.emailAddress === now.email));

/** Asks who is signed in, a few times when the server cannot be reached. Null: nobody. */
async function ask(): Promise<Answer | null> {
  for (let tries = 1; ; tries++) {
    try {
      const response = await fetch(ADDRESS, { cache: "no-store" });
      if (response.status === 401) return null;
      if (response.ok) return (await response.json()) as Answer;
      throw new Error(`The server answered ${response.status}.`);
    } catch (error) {
      if (tries >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** tries));
    }
  }
}

type Session = {
  isLoaded: boolean;
  user: OwnerUser | null;
  getToken: (options?: TokenOptions) => Promise<string | null>;
  signIn: (password: string, email?: string) => Promise<string | null>;
  /** Whether the password was typed on this very page: gone once it is loaded anew. */
  typed: boolean;
  reload: () => Promise<unknown>;
  /** Whether one's own profile is open (components/team/account-dialog.tsx). */
  profile: boolean;
  setProfile: (open: boolean) => void;
  signOut: (options?: SignOutOptions) => Promise<void>;
};
const SessionContext = createContext<Session | null>(null);

function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("The sign-in is used outside its provider.");
  return session;
}

export function ClerkProvider({ children }: { children: ReactNode; publishableKey?: string; appearance?: unknown }) {
  const [state, setState] = useState<{ isLoaded: boolean; user: OwnerUser | null }>({ isLoaded: false, user: null });
  const [profile, setProfile] = useState(false);
  const [typed, setTyped] = useState(false);
  const answer = useRef<Answer | null>(null);
  const asking = useRef<Promise<Answer | null> | null>(null);

  const load = useCallback(() => {
    asking.current ??= ask()
      .then((next) => {
        answer.current = next;
        setState((was) => (was.isLoaded && same(was.user, next?.user) ? was : { isLoaded: true, user: next ? userOf(next.user) : null }));
        return next;
      })
      .finally(() => void (asking.current = null));
    return asking.current;
  }, []);

  useEffect(() => {
    // Not reached at all: the form is shown, and signing in says why.
    load().catch(() => setState((was) => ({ ...was, isLoaded: true })));
  }, [load]);

  const getToken = useCallback(
    async (options?: TokenOptions) => {
      const had = answer.current;
      if (!options?.skipCache && had && had.expiresAt - SOON_MS > Date.now()) return had.token;
      try {
        return (await load())?.token ?? null;
      } catch (error) {
        // Out of reach is not signed out: what is still good is still used.
        if (had && had.expiresAt > Date.now()) return had.token;
        throw error;
      }
    },
    [load],
  );

  const signIn = useCallback(
    async (password: string, email?: string) => {
      const response = await fetch(ADDRESS, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: email || undefined, password }) });
      if (!response.ok) return ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "Something went wrong. Try again.";
      // Before the page behind the form is drawn, which may read it.
      setTyped(true);
      await load();
      return null;
    },
    [load],
  );

  const signOut = useCallback(async (options?: SignOutOptions) => {
    await fetch(ADDRESS, { method: "DELETE" });
    window.location.assign(options?.redirectUrl ?? "/");
  }, []);

  const session = useMemo(() => ({ ...state, getToken, signIn, typed, signOut, reload: load, profile, setProfile }), [state, getToken, signIn, typed, signOut, load, profile]);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useUser() {
  const { isLoaded, user } = useSession();
  return { isLoaded, isSignedIn: user !== null, user };
}

export function useAuth() {
  const { isLoaded, user, getToken, signOut } = useSession();
  return { isLoaded, isSignedIn: user !== null, userId: user?.id ?? null, sessionId: user?.id ?? null, orgId: null, orgRole: null, sessionClaims: null, getToken, signOut };
}

/** The profile is one's own name and password (components/team/account-dialog.tsx). */
export function useClerk() {
  const { signOut, setProfile } = useSession();
  return { signOut, openUserProfile: () => setProfile(true) };
}

export function useProfile() {
  const { user, profile, setProfile } = useSession();
  return { name: user?.fullName ?? "", open: profile, setOpen: setProfile };
}

/** For the sign-in form: resolves to what went wrong, or null once signed in. */
export const usePasswordSignIn = () => useSession().signIn;

/** Whether whoever is signed in typed their password on this page just now. */
export const useJustTyped = () => useSession().typed;

/** Asks again who is signed in, after a sign-in that did not go through usePasswordSignIn. */
export const useReloadSession = () => useSession().reload;

/** A button, or whatever it is given to be one. */
export function SignOutButton({ children, signOutOptions }: { children?: ReactNode; signOutOptions?: SignOutOptions }) {
  const { signOut } = useSession();
  const child = Children.count(children) === 1 && isValidElement(children) ? (children as ReactElement<{ onClick?: (event: MouseEvent) => void }>) : <button type="button">{children ?? "Sign out"}</button>;
  return cloneElement(child, { onClick: () => void signOut(signOutOptions) });
}
