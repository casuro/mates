"use client";

import { createContext, useContext, useEffect } from "react";
import { useQuery } from "convex/react";
import { usePathname } from "next/navigation";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { accountOptionalPath, selectedAccountId, type AccountKind } from "@/lib/account-selection";
import { useCurrentOrgId } from "@/hooks/useCurrentOrg";
import { OWN_SERVER } from "@/lib/edition-settings";

// The selected account, validated server-side from the cookie: nothing is
// shown until it is known.
const AccountContext = createContext<{
  accountKind: AccountKind;
  accountId: Id<"organizations"> | null;
  accountName: string | null;
}>({
  accountKind: "unknown",
  accountId: null,
  accountName: null,
});

export function AccountProvider({ children, userSynced }: {
  children: React.ReactNode;
  userSynced: boolean;
}) {
  const cookieAccountId = useCurrentOrgId();
  const pathname = usePathname() || "/";
  const selectedAccount = useQuery(
    api.core.organizations.utils.getSelectedAccount,
    cookieAccountId && userSynced ? { accountId: cookieAccountId } : "skip",
  );
  const accountKind: AccountKind = selectedAccount ? "organization" : "unknown";

  const accountId = selectedAccountId(selectedAccount ?? null) as Id<"organizations"> | null;
  const accountName = selectedAccount?.name ?? null;
  if (accountKind === "unknown" && !accountOptionalPath(pathname)) return null;
  return (
    <AccountContext.Provider value={{ accountKind, accountId, accountName }}>
      {OWN_SERVER && accountName && <TabTitle name={accountName} />}
      {children}
    </AccountContext.Provider>
  );
}

/** The browser tab goes by the server's name. Next writes the page's own title after a navigation, so it is put back. */
function TabTitle({ name }: { name: string }) {
  useEffect(() => {
    const put = () => { if (document.title !== name) document.title = name; };
    put();
    const seen = new MutationObserver(put);
    seen.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => seen.disconnect();
  }, [name]);
  return null;
}

export function useAccount() {
  return useContext(AccountContext);
}
