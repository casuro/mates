// Where this phone's mates are: one place at a time. All of it is public but what opens it (a session, the phone's own key), which is
// kept apart from it (connection.ts, server-session.ts, mac/).

export type CloudConnection = { kind: "cloud" };
/** A Mates server somebody hosts themselves. */
export type ServerConnection = {
  kind: "server";
  /** Names it in whatever is kept of it: `own <convexUrl>`, as on the Mac (apps/desktop/electron/cloud/servers.cjs). */
  key: string;
  name: string;
  appUrl: string;
  convexUrl: string;
  /** It signs a phone in on its own page. Without it, an older one: with an email and its password. */
  browser: boolean;
};
/** The Mac app of this person, for the mates that live there (apps/web/src/lib/phone-link/README.md). */
export type MacConnection = {
  kind: "mac";
  name: string;
  /** Where it may be found, the likeliest first. */
  hosts: string[];
  port: number;
  /** The Mac's public key, base64url. */
  key: string;
};
export type Connection = CloudConnection | ServerConnection | MacConnection;
