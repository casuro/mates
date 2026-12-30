// The app's three settings, read once. Expo inlines EXPO_PUBLIC_* at build
// time only when each is spelled out in full, so they are not looked up by
// a computed name.

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set. Copy apps/mobile/.env.example to .env.local and fill it in.`);
  return value;
}

export const env = {
  clerkPublishableKey: required("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY),
  convexUrl: required("EXPO_PUBLIC_CONVEX_URL", process.env.EXPO_PUBLIC_CONVEX_URL),
  appUrl: required("EXPO_PUBLIC_APP_URL", process.env.EXPO_PUBLIC_APP_URL).replace(/\/+$/, ""),
};
