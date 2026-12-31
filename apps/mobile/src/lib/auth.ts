import { useCallback, useMemo, useSyncExternalStore } from "react";
import { connection, useConnection } from "./connection";
import type { Connection } from "./connection-types";
import { CLOUD } from "./env-cloud";
import { onServerSession, sessionOn } from "./server-auth";
import type { ServerUser } from "./server-session";

// Who is signed in, whichever place the phone is connected to. Mates Cloud
// tells it here (cloud-auth.tsx, the one file that knows Clerk); a server of
// somebody's own has a session of its own (server-session.ts). A Mac has no
// sign-in at all. Screens ask here and never which of them it is.

export type Person = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  email: string;
  imageUrl: string | null;
};
/** `loaded` false: not known yet. */
export type Auth = { loaded: boolean; person: Person | null };

/** What the cloud's sign-in tells. `key` changes when Convex has to be given another token. */
export type CloudFace = Auth & {
  key: string;
  /** A token for Convex; null when nobody is signed in. */
  token(fresh: boolean): Promise<string | null>;
  sessionToken(): Promise<string | null>;
  /** Opens the sign-in sheet; false when it was closed. */
  signIn(): Promise<boolean>;
  signOut(): Promise<void>;
};

const NOBODY: Auth = { loaded: true, person: null };
const UNKNOWN: Auth = { loaded: false, person: null };

let cloud: CloudFace | null = null;
const cloudListeners = new Set<() => void>();
/** For cloud-auth.tsx: what it knows now, or null while it is not there. */
export function tellCloud(face: CloudFace | null): void {
  cloud = face;
  for (const listener of cloudListeners) listener();
}

let ownUser: ServerUser | null = null;
let ownAuth: Auth = NOBODY;
/** The same object for the same person, as a store has to answer. */
function ownFace(user: ServerUser | null): Auth {
  if (user !== ownUser) {
    ownUser = user;
    ownAuth = user
      ? { loaded: true, person: { ...user, fullName: [user.firstName, user.lastName].filter(Boolean).join(" ") || null, imageUrl: null } }
      : NOBODY;
  }
  return ownAuth;
}

function authOn(place: Connection | null): Auth {
  if (place?.kind === "cloud" && CLOUD) return cloud ?? UNKNOWN;
  if (place?.kind === "server") return ownFace(sessionOn(place).user());
  return NOBODY;
}

function subscribe(listener: () => void): () => void {
  cloudListeners.add(listener);
  const stop = onServerSession(listener);
  return () => {
    cloudListeners.delete(listener);
    stop();
  };
}

export function useAuth(): Auth {
  const { connection: place } = useConnection();
  return useSyncExternalStore(subscribe, () => authOn(place));
}
export const usePerson = (): Person | null => useAuth().person;

/** Who it is, as the place says it now: a name kept from the last time may have been changed there since. */
export async function personNow(): Promise<Person | null> {
  const place = connection();
  if (place?.kind === "server") await sessionOn(place).token();
  return authOn(connection()).person;
}

/** What a request to the place's web app carries as its Bearer. Asked for each request, outside React too. */
export async function sessionToken(): Promise<string | null> {
  const place = connection();
  if (place?.kind === "server") return sessionOn(place).session();
  return place?.kind === "cloud" ? ((await cloud?.sessionToken()) ?? null) : null;
}

/** Ends the sign-in and nothing else: `disconnect` is what a person's "Sign out" does (leaving.ts). */
export async function endSignIn(place: Connection): Promise<void> {
  if (place.kind === "cloud") await cloud?.signOut();
  // The phone has forgotten it at once. The server is told meanwhile: nobody waits for that.
  if (place.kind === "server") void sessionOn(place).signOut();
}

/** Opens Mates Cloud's sign-in; false when the person closed it. */
export async function signInToCloud(): Promise<boolean> {
  if (!cloud?.loaded) throw new Error("The sign-in is not there yet.");
  // Left without a connection, and so still signed in there: the next one may be somebody else.
  if (cloud.person && connection()?.kind !== "cloud") await cloud.signOut();
  return cloud.signIn();
}

/** For Convex (convex/react ConvexProviderWithAuth). */
export function useConvexSignIn(): {
  isLoading: boolean;
  isAuthenticated: boolean;
  fetchAccessToken(options: { forceRefreshToken: boolean }): Promise<string | null>;
} {
  const { connection: place } = useConnection();
  const { loaded, person } = useAuth();
  const signedIn = person !== null;
  const key = useSyncExternalStore(subscribe, () => (place?.kind === "cloud" ? (cloud?.key ?? "") : ""));
  const fetchAccessToken = useCallback(
    async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
      if (place?.kind === "server") return sessionOn(place).token(forceRefreshToken);
      return (await cloud?.token(forceRefreshToken).catch(() => null)) ?? null;
    },
    // Another key is another sign-in, whose token Convex has to be given.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [place, key],
  );
  return useMemo(() => ({ isLoading: !loaded, isAuthenticated: signedIn, fetchAccessToken }), [loaded, signedIn, fetchAccessToken]);
}
