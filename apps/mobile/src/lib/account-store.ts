import * as SecureStore from "expo-secure-store";

// The selected account, kept on the device: what the browser keeps in its
// convex_org_id cookie. It is only a claim; Convex checks the membership
// every time it is used.

const KEY = "casuro.account";

// The header that carries it to the web app's routes, in place of the
// cookie (apps/web/src/lib/org-cookie.ts ACCOUNT_HEADER).
export const ACCOUNT_HEADER = "X-Casuro-Account";

export async function readAccountId(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(KEY);
  } catch {
    return null;
  }
}

export async function writeAccountId(accountId: string | null): Promise<void> {
  try {
    if (accountId) await SecureStore.setItemAsync(KEY, accountId);
    else await SecureStore.deleteItemAsync(KEY);
  } catch {
    // The choice still holds for this run; it is asked again next launch.
  }
}
