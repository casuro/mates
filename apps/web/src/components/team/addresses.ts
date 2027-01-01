import { iphoneAddress, joinedPath } from "@/lib/owner-sign-in/iphone";
import { siteUrl } from "@/lib/site";

/** Where a provider sends people back to. Shown to copy, so it is the address this page was opened at. */
export const returnAddress = () => `${window.location.origin}/api/session/return`;
export const joinLink = (token: string) => `${window.location.origin}/join/${token}`;
export const newPasswordLink = (token: string) => `${window.location.origin}/new-password/${token}`;
/** This server for the iPhone app: the address it was given, else the one this page was opened at, or null when neither is https. */
export const thisServer = () => iphoneAddress(siteUrl(), window.location.origin);
export const joined = () => joinedPath(siteUrl(), window.location.origin);
