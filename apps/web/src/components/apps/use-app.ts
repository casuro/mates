"use client";

import { useQuery } from "convex/react";
import type { OwnAvatar } from "@/lib/own-avatar";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../convex/_generated/api";

// Ids as the platform's functions take them, so a page passes the route's
// string straight through without naming the table itself.
export type AppId = FunctionArgs<typeof api.microApps.apps.get>["appId"];
export type ReleaseId = FunctionArgs<typeof api.microApps.releases.rollback>["releaseId"];
export type MemberId = FunctionArgs<typeof api.microApps.members.removeMember>["memberId"];

export function asAppId(id: string): AppId {
  return id as AppId;
}

/** One app with its builder session, last releases and address; undefined while loading. */
export function useApp(appId: string) {
  return useQuery(api.microApps.apps.get, { appId: asAppId(appId) });
}

/** The mate an app's builder works as, as the chat draws it; null for Casuro's builder. */
export interface BuilderFace {
  name: string;
  shape: string | null;
  avatar?: OwnAvatar | null;
}

export function useBuilderFace(appId: string): BuilderFace | null {
  const data = useApp(appId) as { mate?: BuilderFace | null } | null | undefined;
  return data?.mate ?? null;
}
