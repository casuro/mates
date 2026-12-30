// Who runs this copy: the addresses in its emails, pages and links. The web
// app and Convex both read this file, so it imports nothing but the name.

/** The web app's own address. Set NEXT_PUBLIC_BASE_APP_URL in the web app and in Convex. */
export const WEB_URL = process.env.NEXT_PUBLIC_BASE_APP_URL || "http://localhost:3000";

/** The sender of its emails, on a domain verified with Resend. Set EMAIL_FROM in Convex. */
export const EMAIL_FROM = process.env.EMAIL_FROM || "Mates <onboarding@resend.dev>";

/** Where people write for help, and where reports go. Set NEXT_PUBLIC_SUPPORT_EMAIL in both; without it nothing is shown or sent. */
export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "";

/** Where an email's unsubscribe goes. */
export const UNSUBSCRIBE_EMAIL = SUPPORT_EMAIL;

/** The contact and privacy links at the foot of an email. */
export const CONTACT_URL = `mailto:${SUPPORT_EMAIL}`;

/** The privacy policy, for the same place. Set NEXT_PUBLIC_PRIVACY_URL in Convex. */
export const PRIVACY_URL = process.env.NEXT_PUBLIC_PRIVACY_URL || WEB_URL;

/** What its model calls tell OpenRouter about the app that makes them (HTTP-Referer, X-Title). Null tells it nothing. */
export const MODEL_CALLER: { url: string; name: string } | null = null;

export { PRODUCT_NAME } from "./product";
