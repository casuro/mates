import type { ReactNode } from "react";

// The feedback board behind "Give feedback" in the profile menu. There is
// none here, so the item is not shown (EDITIONS.md).

export type UserJotTarget = { to: "home" | "updates" | "feedback" | "roadmap" | "messages" | "notifications" };

export function UserJotProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function useUserJot(): { enabled: boolean; open: (target?: UserJotTarget) => void } {
  return { enabled: false, open: () => undefined };
}
