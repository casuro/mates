// How the web app of an own server reaches the iPhone app. Pure; tests/iphone-own-server.test.mjs.

/** The app's own scheme (apps/mobile/app.json). It is written here and nowhere else: a request never names where its code goes. */
const SCHEME = "mates";

export const APP_STORE_URL = "https://apps.apple.com/app/id6839016612";

/** Ends the app's sign-in: the sheet it opened /sign-in/mac in hands this address to it. */
export const signedInLink = (code: string, state: string) => `${SCHEME}://signed-in?${new URLSearchParams({ code, state })}`;

/** Opens the app with this server's address filled in. The app asks before it connects. */
export const serverLink = (address: string) => `${SCHEME}://server?url=${encodeURIComponent(address)}`;

/** The first of these addresses the app can connect to, as an origin, or null: it speaks to no server without https. */
export function iphoneAddress(...addresses: (string | undefined)[]): string | null {
  for (const address of addresses) {
    if (address && URL.canParse(address) && new URL(address).protocol === "https:") return new URL(address).origin;
  }
  return null;
}

/** Where somebody goes who has just taken up an invitation: to a page that offers the app, or straight in where it could not connect. */
export const joinedPath = (...addresses: (string | undefined)[]) => (iphoneAddress(...addresses) ? "/join" : "/");
