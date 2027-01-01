import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ClerkProvider, getClerkInstance, useAuth, useUser } from "@clerk/expo";
import { useHostedAuth } from "@clerk/expo/hosted-auth";
import { tokenCache } from "@clerk/expo/token-cache";
import { tellCloud, usePerson, type Person } from "./auth";
import { askingCloud, settleCloud, useConnection } from "./connection";
import { CLOUD } from "./env-cloud";

// Mates Cloud's sign-in, which is Clerk's. The one file that knows it: it
// draws nothing, stands beside the screens and tells auth.ts who is signed
// in, so that changing the place never rebuilds the navigator.
//
// It is there while the phone is connected to Mates Cloud, or nobody is signed
// in anywhere: the first screen offers it, and an update asks it whether
// somebody is signed in (connection.ts). Signed in to a server, or on a Mac,
// Clerk is never asked anything.

//
// The phone's screens and the car's (src/car) each hold one, since either may
// be there without the other. The first is the one that works, for as long as
// it is there: two would each have a sign-in of their own.

const held: object[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const tell = () => listeners.forEach((listener) => listener());

export function CloudAuth() {
  const [me] = useState(() => ({}));
  useLayoutEffect(() => {
    held.push(me);
    tell();
    return () => {
      held.splice(held.indexOf(me), 1);
      tell();
    };
  }, [me]);
  const first = useSyncExternalStore(subscribe, () => held[0] === me);
  return first ? <Working /> : null;
}

function Working() {
  const { connection } = useConnection();
  const person = usePerson();
  const elsewhere = connection?.kind === "mac" || (connection?.kind === "server" && person !== null);
  if (!CLOUD || elsewhere) return null;
  return (
    <ClerkProvider publishableKey={CLOUD.clerkPublishableKey} tokenCache={tokenCache}>
      <Tell />
    </ClerkProvider>
  );
}

const session = () => getClerkInstance().session;

function Tell() {
  const { isLoaded, isSignedIn, orgId, orgRole, sessionId, sessionClaims } = useAuth();
  const { user } = useUser();
  const { startHostedAuth } = useHostedAuth();
  // The hook hands back a new function each time; the last one is used.
  const start = useRef(startHostedAuth);
  useLayoutEffect(() => {
    start.current = startHostedAuth;
  });

  const id = isSignedIn ? (user?.id ?? null) : null;
  const firstName = user?.firstName ?? null;
  const lastName = user?.lastName ?? null;
  const fullName = user?.fullName ?? null;
  const email = user?.primaryEmailAddress?.emailAddress ?? "";
  const imageUrl = user?.imageUrl ?? null;
  // Signed in and nobody to name yet is not known yet.
  const loaded = isLoaded && (!isSignedIn || id !== null);
  const template = sessionClaims?.aud === "convex" ? undefined : "convex";

  useLayoutEffect(() => {
    const person: Person | null = id ? { id, firstName, lastName, fullName, email, imageUrl } : null;
    tellCloud({
      loaded,
      person,
      key: [sessionId, orgId, orgRole].join(" "),
      token: async (fresh) => (await session()?.getToken({ template, skipCache: fresh })) ?? null,
      sessionToken: async () => (await session()?.getToken()) ?? null,
      signIn: async () => (await start.current({ mode: "sign-in" })).createdSessionId !== null,
      signOut: () => getClerkInstance().signOut(),
    });
    if (loaded && askingCloud()) settleCloud(person !== null);
  }, [loaded, id, firstName, lastName, fullName, email, imageUrl, sessionId, orgId, orgRole, template]);
  useEffect(() => () => tellCloud(null), []);
  return null;
}
