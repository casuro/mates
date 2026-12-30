import { SUPPORT_EMAIL, WEB_URL } from "../../convex/lib/instance";
import { PRODUCT_NAME, PRODUCT_NAMES } from "../../convex/lib/product";

export { PRODUCT_NAME, PRODUCT_NAMES, SUPPORT_EMAIL };

// What the site says it is, in its page metadata, its share previews and its
// emails, and where it is. Who runs it is in convex/lib/instance.ts, which
// each edition has its own of (EDITIONS.md).

export const SITE_NAME = PRODUCT_NAME;

export const SITE_URL = WEB_URL;

export const SITE_DESCRIPTION =
  "AI mates that work on their own computer for you, and apps you build by describing them.";

/** Where this deployment is, asked when it is needed. */
export const siteUrl = (): string => (process.env.NEXT_PUBLIC_BASE_APP_URL || SITE_URL).replace(/\/+$/, "");
