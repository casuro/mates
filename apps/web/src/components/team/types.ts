// What the screens of an own server's team sign-in work with. They are given
// what they show and told what to call, so that each can be drawn alone.

export type TeamRole = "admin" | "member";

/** How the team gets in. The admin's own password works with both. */
export type SignInWay = "password" | "provider";

export type ProviderKind = "google" | "microsoft" | "okta" | "oidc";

/** What an admin fills in. `secret` is empty when one is saved and stays. */
export type ProviderDraft = {
  kind: ProviderKind;
  /** On the button of the sign-in page, for a provider that is none of the three. */
  name: string;
  /** Microsoft: the tenant's id. Okta: its domain. Any other: the issuer's address. Google has none. */
  where: string;
  clientId: string;
  secret: string;
};

export type ProviderTest = { state: "idle" } | { state: "testing" } | { state: "passed"; as: string } | { state: "failed"; why: string };

export type TeamInvite = { id: string; email: string; role: TeamRole };

export type TeamPerson = { id: string; name: string; email: string; role: TeamRole; imageUrl?: string; you?: boolean; invited?: boolean; /** The first admin, who stays one. */ first?: boolean };
