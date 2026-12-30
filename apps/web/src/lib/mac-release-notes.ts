import list from "./mac-release-notes.json";

// What is new in each version of Mates for Mac, newest first. The one list:
// the page /changelog shows it, the Mac app takes it along (apps/desktop,
// src/whats-new.ts) and its release script puts it in the update feed. Every
// released version has an entry; one with nothing to tell has an empty `text`.
// The list is the edition's own (EDITIONS.md): empty here, as nobody released
// the Mac app you build.
// tests/mac-release-notes.test.mjs says what an entry must look like.

export type ReleaseNote = {
  version: string;
  title: string;
  text: string;
  /** Its own page: /changelog/0-0-2 on the site of whoever releases the app. */
  url: string;
  /** 16:9, a file in public/changelog. */
  picture?: string;
};

export const releaseNotes: ReleaseNote[] = list;

/** "0.0.2" as it stands in an address: "0-0-2". */
export const versionSlug = (version: string) => version.replaceAll(".", "-");

export const noteBySlug = (slug: string) => releaseNotes.find((n) => versionSlug(n.version) === slug);

/** Where this server has the picture: it is served from every host that runs the page. */
export const picturePath = (note: ReleaseNote) => note.picture && new URL(note.picture).pathname;
