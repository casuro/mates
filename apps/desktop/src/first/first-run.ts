// The first start (FirstRun.tsx draws it): when it is shown, its pages, and all it says. No React here, so the tests read it as it is.

/** Where `remember` keeps that it was finished, left, or never needed. */
export const FIRST_RUN = "first-run";

/** Whether to begin with it. Null: not known before the mates of the cloud are here. `used`: there is something of theirs, or there was. */
export function isFirst({ kept, used, whole }: { kept: string | null; used: boolean; whole: boolean }): boolean | null {
  if (kept || used) return false;
  return whole ? true : null;
}

/** What a page shows over its words: a scene of the app (scenes/), a picture on "welcome", and the form of the first mate on "first". */
export type SceneId = "mates" | "computer" | "phone" | "apps" | "wingmate" | "activity";
export type Page = { id: "welcome" | SceneId | "first"; title: string; line: string };
const PAGES: Page[] = [
  { id: "welcome", title: "You’re in!", line: "Your new team is ready to meet you." },
  { id: "mates", title: "Mates", line: "Mates are your new teammates, and each one takes a job off your hands." },
  { id: "computer", title: "Computer", line: "Every mate has its own computer, so it can work while you do something else." },
  { id: "phone", title: "Phone", line: "Your mates have their own phone number and can make calls for you." },
  { id: "apps", title: "Apps", line: "Tell a mate what you need, and it builds you a small app that is yours to keep." },
  { id: "wingmate", title: "Wingmate", line: "Wingmate looks at your screen with you and helps in any app on your Mac." },
  { id: "activity", title: "Activity", line: "Here you can see what your mates did today and what they need from you." },
  { id: "first", title: "Your first mate", line: "Let’s start with one. What would you like help with?" },
];
/** In place of its line, when nothing here can run a mate yet. */
export const RUN_ON = "What should your mates run on?";
/** Wingmate only where it is offered. Somebody who has mates, as one who just signed in may, makes no first one. */
export const pagesFor = ({ wingmate, mates }: { wingmate: boolean; mates: boolean }) => PAGES.filter((p) => (p.id === "wingmate" ? wingmate : p.id !== "first" || !mates));
