// The link a member of a public app follows to sign in through Mates,
// coming back to `returnPath` (a path of this app, "/" by default). Safe in
// client and server code: it is only an address, answered by the gateway.
// A private app needs no link: everyone is signed in before they arrive.
export function signInUrl(returnPath = "/"): string {
  const path = returnPath.startsWith("/") && !returnPath.startsWith("//") ? returnPath : "/";
  return `/_casuro/sign-in?return=${encodeURIComponent(path)}`;
}
