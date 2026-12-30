"use client";

import { Books, GearSix, RocketLaunch } from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";
import { PublishPanel } from "./publish-panel";
import { CodePanel } from "./panels/code";
import { hasJobs, JobsPanel } from "./panels/jobs";
import { PeoplePanel } from "./panels/people";
import { PlaybookPanel } from "./panels/playbook";
import { SecretsPanel } from "./panels/secrets";
import { SettingsPanel } from "./panels/settings";
import { WebhooksPanel, hasWebhooks, type OpenWebhooks } from "./panels/webhooks";
import type { AppRecord, AppRelease, AppSession } from "./types";

// Everything about an app that is not building it is on the back of the
// canvas: the Settings button in the app's bar turns the preview over, and
// there are three tabs there, so the builder's chat stays beside it.
//
// - Settings: its name, pausing it, deleting it.
// - Publish: the app's address and the button that puts it live, and under
//   them a tab each for what goes out with it: its versions, the history
//   of its code, its secrets, its webhook routes and its jobs when it has
//   any, and who has access.
// - Playbook: the app on the shelf for others to start from.
//
// Which tab is showing is in the address (?panel=publish&tab=secrets), so
// a link can open one.

export const APP_PANELS = [
  { key: "settings", label: "Settings", icon: GearSix },
  { key: "publish", label: "Publish", icon: RocketLaunch },
  { key: "playbook", label: "Playbook", icon: Books },
] as const;

export type AppPanelKey = (typeof APP_PANELS)[number]["key"];

/** The tabs inside Publish. */
export const PUBLISH_TABS = ["versions", "code", "secrets", "webhooks", "access", "jobs"] as const;
export type PublishTab = (typeof PUBLISH_TABS)[number];

// Views that were tabs of their own before they were folded into Publish:
// a link to one still lands where its content now is.
const MOVED: Record<string, PublishTab> = {
  code: "code",
  secrets: "secrets",
  people: "access",
  access: "access",
  model: "versions",
  data: "versions",
};

export function asAppPanel(value: string | null): AppPanelKey | null {
  if (!value) return null;
  return APP_PANELS.find((p) => p.key === value)?.key ?? (value in MOVED ? "publish" : null);
}

/** The tab inside Publish that an address asks for: its own `tab`, or an old tab's name as `panel`. */
export function asPublishTab(tab: string | null, panel: string | null): PublishTab {
  const named = PUBLISH_TABS.find((t) => t === tab);
  if (named) return named;
  return (panel && MOVED[panel]) || "versions";
}

/** The tabs an app has: no Playbook for one that was itself started from a playbook. */
export function appPanels(fromPlaybook?: boolean) {
  return APP_PANELS.filter((p) => !(fromPlaybook && p.key === "playbook"));
}

/**
 * The back of the canvas: a tab for each view, and the view. Drawn in the
 * same frame as the preview on its front (app/apps/[appId]/page.tsx turns
 * one into the other).
 */
export function AppBackSide({
  app,
  session,
  releases,
  address,
  panel,
  isPlaybook,
  onOpen,
  publishTab,
  onPublishTab,
  webhooks,
}: {
  /** The webhook routes each space opens (microApps.apps.get). */
  webhooks?: OpenWebhooks | null;
  /** The tab showing inside Publish. */
  publishTab: PublishTab;
  onPublishTab: (tab: PublishTab) => void;
  app: AppRecord | undefined;
  session: AppSession | null;
  releases: AppRelease[];
  address: string | null;
  /** The tab showing; null while the canvas is face up. */
  panel: AppPanelKey | null;
  /** The app is on the shelf as a playbook: its tab manages it. */
  isPlaybook?: boolean;
  onOpen: (panel: AppPanelKey) => void;
}) {
  const panels = appPanels(Boolean(session?.playbook));
  return (
    <div className="flex h-full flex-col">
      <div
        role="tablist"
        aria-label="App settings"
        className="flex h-9 shrink-0 items-center justify-center-safe gap-4 overflow-x-auto border-b border-casuro-dark/8 px-1.5 [scrollbar-width:none]"
      >
        {panels.map(({ key, label, icon: Icon }) => {
          const on = panel === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onOpen(key)}
              className={cn(
                "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-casuro-dark/25",
                on ? "bg-casuro-muted font-medium text-casuro-dark" : "text-casuro-dark/55 hover:bg-casuro-muted hover:text-casuro-dark",
              )}
            >
              <Icon weight={on ? "regular" : "light"} className="size-3.5" />
              {key === "playbook" && isPlaybook ? "Manage playbook" : label}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Each view sets its own width: a form reads well narrow, a table
            of records wants the room. */}
        <div role="tabpanel" className="w-full px-6 pt-5 pb-10">
          {app && panel === "publish" && (
            <PublishPanel
              appId={app._id}
              name={app.name}
              coverUrl={app.cover?.url ?? null}
              address={address}
              headCommit={session?.headCommit ?? null}
              dataModel={session?.dataModel ?? null}
              liveReleaseId={app.liveReleaseId ?? null}
              releases={releases}
              paused={app.status === "paused"}
              visibility={app.visibility}
              // A link to Webhooks for an app with none lands on Versions.
              tab={publishTab === "webhooks" && !hasWebhooks(webhooks) ? "versions" : publishTab}
              onTab={(key) => onPublishTab(asPublishTab(key, null))}
              sections={[
                { key: "code", label: "Code history", content: <CodePanel app={app} /> },
                { key: "secrets", label: "Secrets", content: <SecretsPanel app={app} /> },
                // Only for an app that declares routes an outside service calls.
                ...(webhooks && hasWebhooks(webhooks)
                  ? [{ key: "webhooks", label: "Webhooks", content: <WebhooksPanel slug={app.slug} open={webhooks} /> }]
                  : []),
                { key: "access", label: "Access", content: <PeoplePanel app={app} /> },
                ...(hasJobs(app, releases) ? [{ key: "jobs", label: "Background tasks", content: <JobsPanel app={app} /> }] : []),
              ]}
            />
          )}
          {app && panel === "settings" && <SettingsPanel app={app} />}
          {app && panel === "playbook" && <PlaybookPanel app={app} />}
        </div>
      </div>
    </div>
  );
}
