import { env } from "./env";

// Who runs the server this app is built for, and where a person is pointed to:
// the privacy policy and terms (the App Store wants the policy reachable in
// the app) and where to write. Each edition has its own (EDITIONS.md).
export const PRIVACY_URL = process.env.EXPO_PUBLIC_PRIVACY_URL || env.appUrl;
export const TERMS_URL = process.env.EXPO_PUBLIC_TERMS_URL || env.appUrl;
export const SUPPORT_EMAIL = process.env.EXPO_PUBLIC_SUPPORT_EMAIL || "support@example.com";
