// Mates Cloud's address and sign-in, as this build was made with them.
// Expo inlines EXPO_PUBLIC_* at build time only when each is spelled out in
// full, so they are not looked up by a computed name.

const clerkPublishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY;
const convexUrl = process.env.EXPO_PUBLIC_CONVEX_URL;
const appUrl = process.env.EXPO_PUBLIC_APP_URL?.replace(/\/+$/, "");

export type Cloud = { clerkPublishableKey: string; convexUrl: string; appUrl: string };

/** Null in a build without all three (.env.example): it connects to a server or a Mac only. */
export const CLOUD: Cloud | null = clerkPublishableKey && convexUrl && appUrl ? { clerkPublishableKey, convexUrl, appUrl } : null;
