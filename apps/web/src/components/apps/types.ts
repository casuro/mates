// What the Apps pages read from the platform.
// The queries' own return types win wherever they are known; these name
// the shapes a list callback or a prop is handed, so the pages stay typed
// even where a value is passed on.

import type { ReleaseStatus } from "./logic";

export type AppStatus = "draft" | "live" | "paused" | "deleted";
export type AppVisibility = "private" | "public";
export type AppSpace = "preview" | "live";
export type AppRole = "admin" | "member";

export interface AppSummary {
  _id: string;
  name: string;
  slug: string;
  status: AppStatus;
  visibility: AppVisibility;
  updatedAt: number;
  liveReleaseNumber?: number | null;
  /** A picture of the app's first page, once the builder's sandbox has taken one. */
  coverUrl?: string | null;
}

export interface AppRelease {
  _id: string;
  number: number;
  commit: string;
  tag: string;
  status: ReleaseStatus;
  error?: string;
  rollbackOf?: string;
  /** The data model when this version was made. */
  dataModel?: string;
  /** The job routes this version declares (microAppReleases.jobs). */
  jobs?: AppJob[];
  /** The webhook routes this version declared: what its live app opens. */
  webhooks?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface AppSession {
  _id: string;
  stage: "design" | "build" | "ready";
  dataModel?: string;
  dataModelApprovedAt?: number;
  previewUrl?: string;
  headCommit?: string;
  /** Since when its first page works, while the first version is being built. */
  firstPageAt?: number;
  /** The playbook this app was started from, when it was. */
  playbook?: { title: string; seeded: boolean };
  /** Stamped by every wake of the preview and every builder turn. */
  updatedAt: number;
}

export interface AppRecord {
  _id: string;
  name: string;
  slug: string;
  status: AppStatus;
  visibility: AppVisibility;
  liveReleaseId?: string;
  sessionId?: string;
  infra?: unknown;
  provisionError?: string;
  /** The copy of its code in its owner's GitHub (microApps.github). */
  github?: { fullName: string };
  /** A picture of the app's first page (microApps.cover). */
  cover?: { url: string; commit?: string; at: number };
  /** The owner secrets the app's code reads, from its casuro.json (microApps.neededSecrets). */
  neededSecrets?: { name: string; description: string; host?: string; header?: string; format?: string }[];
  /** The job routes the latest saved version declares (microApps.jobs). */
  jobs?: AppJob[];
  /** The webhook routes of the latest saved version, from its casuro.json (microApps.webhooks): what the preview opens. */
  webhooks?: string[];
}

/** A job route an app declares: a schedule when everyMinutes is set. */
export interface AppJob {
  path: string;
  everyMinutes?: number;
}

export interface AppCommit {
  _id: string;
  sha: string;
  message: string;
  files: string[];
  at: number;
}

export interface AppSecret {
  name: string;
  space: AppSpace;
  source: "platform" | "owner";
  updatedAt: number;
  /** The app does not get it: it now sends it somewhere its owner has not agreed to. */
  held?: boolean;
}

export interface AppMember {
  _id: string;
  email: string;
  role: AppRole;
  /** Whether they have signed in to the app since being added. */
  joined: boolean;
  createdAt: number;
}
