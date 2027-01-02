"use client";

import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";
import { useAppsEnabled } from "@/components/apps/apps-gate";
import type { AppStatus, AppSummary } from "@/components/apps/types";

/** One thing of the Library, whatever its kind is. */
export interface LibraryItem {
  id: string;
  kind: "app" | "lesson";
  name: string;
  href: string;
  at: number;
  /** How an app stands, said with its name. */
  state?: string;
}

const STATUS_WORD: Record<AppStatus, string> = { draft: "Draft", live: "Live", paused: "Paused", deleted: "Deleted" };

/** The workspace's apps, where Apps is on, and the person's own lessons, the latest first. Undefined until both are here. */
export function useLibrary(): { items: LibraryItem[] | undefined; appsEnabled: boolean | undefined } {
  const { accountId } = useAccount();
  const appsEnabled = useAppsEnabled();
  const apps = useQuery(api.microApps.apps.list, accountId && appsEnabled ? { organizationId: accountId } : "skip") as AppSummary[] | undefined;
  const lessons = useQuery(api.lessons.lessons.list);
  const items = useMemo(() => {
    if (!lessons || appsEnabled === undefined || (appsEnabled && !apps)) return undefined;
    return [
      ...(apps ?? []).map((app): LibraryItem => ({ id: app._id, kind: "app", name: app.name, href: `/apps/${app._id}`, at: app.updatedAt, state: STATUS_WORD[app.status] })),
      ...lessons.map((lesson): LibraryItem => ({ id: lesson.key, kind: "lesson", name: lesson.title, href: `/library/lessons/${lesson.key}`, at: lesson.updatedAt })),
    ].sort((a, b) => b.at - a.at);
  }, [apps, lessons, appsEnabled]);
  return { items, appsEnabled };
}
