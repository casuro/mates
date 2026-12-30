import type { ReactNode } from "react";

// Where an edition would follow how the app is used (EDITIONS.md). This one
// sends nothing anywhere.

export function AnalyticsProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function AnalyticsIdentitySync() {
  return null;
}
