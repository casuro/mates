"use client";

import { useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { ArrowSquareOut, Globe } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { UnderlineTabs } from "@/components/panel/underline-tabs";
import { dataModelChanges, errorMessage, releaseInProgress } from "./logic";
import { DataModelText } from "./design-step";
import { AppCover } from "./app-cover";
import type { AppRelease, AppVisibility } from "./types";
import { asAppId, type ReleaseId } from "./use-app";
import { ReleaseProgress } from "./back/publish/release-progress";
import { ROW_ACTION, VersionList } from "./back/publish/version-list";
import { PANEL } from "@/components/brand/corners";

// Publish: where the app is, what is live, and the two things to do with
// its versions. Publishing builds the
// builder's latest saved version into an image and starts it; restoring
// starts an earlier image again without touching the data.
//
// The words a person reads are publish, update, version and restore, the
// ones other builders use. In the code, the database and the docs the same
// things are a release and a rollback.

export function PublishPanel({
  appId,
  name,
  coverUrl,
  address,
  headCommit,
  dataModel,
  liveReleaseId,
  releases,
  paused,
  visibility,
  sections = [],
  tab = "versions",
  onTab = () => undefined,
}: {
  /** More tabs beside Versions: what else goes out with the app. */
  sections?: { key: string; label: string; content: ReactNode }[];
  /** The tab showing: "versions" or a section's key. */
  tab?: string;
  onTab?: (key: string) => void;
  appId: string;
  name: string;
  /** The picture of the app's first page, once there is one. */
  coverUrl: string | null;
  address: string | null;
  headCommit: string | null;
  /** The data model as the builder has it now. */
  dataModel: string | null;
  liveReleaseId: string | null;
  releases: AppRelease[];
  paused: boolean;
  visibility: AppVisibility;
}) {
  const release = useMutation(api.microApps.releases.release);
  const rollback = useMutation(api.microApps.releases.rollback);
  const [releasing, setReleasing] = useState(false);
  const [rollingBackTo, setRollingBackTo] = useState<AppRelease | null>(null);
  const [rollingBack, setRollingBack] = useState(false);
  // The commit an update waits to publish while its owner reads the new data model.
  const [confirming, setConfirming] = useState<{ commit?: string } | null>(null);

  const sorted = [...releases].sort((a, b) => b.number - a.number);
  const inProgress = sorted.some((r) => releaseInProgress(r.status));
  const live = sorted.find((r) => r._id === liveReleaseId) ?? null;
  const upToDate = Boolean(live && headCommit && live.commit === headCommit);

  // A failed release is tried again as a new release of the same version:
  // releases are never changed, so the failed one stays in the list.
  // An update that would change what a published app keeps shows the new
  // data model first, and goes ahead once its owner confirms it.
  const changesData = dataModelChanges(live?.dataModel, dataModel);
  const doRelease = async (commit?: string, accepted = false) => {
    if (changesData && !accepted) {
      setConfirming({ commit });
      return;
    }
    setReleasing(true);
    try {
      await release({ appId: asAppId(appId), ...(commit ? { commit } : {}), ...(accepted ? { acceptDataModel: true } : {}) });
      setConfirming(null);
      toast.success(live ? "Updating the app" : "Publishing the app");
    } catch (e) {
      toast.error(errorMessage(e, "Publishing could not start."));
    } finally {
      setReleasing(false);
    }
  };

  const doRollback = async () => {
    if (!rollingBackTo) return;
    setRollingBack(true);
    try {
      await rollback({ appId: asAppId(appId), releaseId: rollingBackTo._id as ReleaseId });
      toast.success(`Restoring version ${rollingBackTo.number}`);
      setRollingBackTo(null);
    } catch (e) {
      toast.error(errorMessage(e, "The version could not be restored."));
    } finally {
      setRollingBack(false);
    }
  };

  const onTheWay = sorted.find((r) => releaseInProgress(r.status)) ?? null;
  // What the app is to a visitor right now, in one word.
  const state = paused ? "Paused" : live ? "Live" : "Not published";

  return (
    <>
      <div className="mx-auto w-full max-w-[880px] space-y-8">
        {/* The app as visitors meet it: its first page, its address, and
            the one action that changes what they see. */}
        <section className="grid items-center gap-5 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)] sm:gap-7">
          <AppCover url={coverUrl} name={name} className={cn(PANEL, "w-full text-[28px]")} />
          <div className="min-w-0 space-y-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-mono text-[11px] leading-4">
                <span
                  className={cn(
                    paused ? "text-casuro-yellow" : live ? "text-casuro-green" : "text-casuro-dark/55",
                  )}
                >
                  {state}
                </span>
                {live && <span className="text-casuro-dark/75">Version {live.number}</span>}
              </div>
              <div className="flex items-center gap-1.5 font-display text-[21px] leading-7 font-medium tracking-[-0.01em] text-casuro-dark">
                {/* The mark of an address, wherever one is shown. */}
                {address ? <Globe className="size-4 shrink-0 text-casuro-dark/55" aria-hidden /> : null}
                <span className="min-w-0 break-all">{address ? address.replace(/^https:\/\//, "") : "No address yet"}</span>
              </div>
              <p className="text-[12px] text-casuro-dark/55">
                {paused
                  ? "Visitors see a page saying the app is paused."
                  : live
                    ? visibility === "public"
                      ? "Public: anyone with the link."
                      : "Private: your workspace and the people you add."
                    : "It opens here once the app is published."}
              </p>
            </div>

            {onTheWay ? (
              <ReleaseProgress release={onTheWay} />
            ) : (
              live &&
              headCommit &&
              (upToDate ? (
                <p className="text-[12px] text-casuro-dark/55">The latest version is live.</p>
              ) : (
                <p className="text-[12px] text-casuro-dark">Changes since version {live.number}</p>
              ))
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                variant="casuroYellow"
                size="sm"
                className="h-8 rounded-full px-4 text-[13px] font-medium"
                onClick={() => void doRelease()}
                disabled={releasing || inProgress || !headCommit || upToDate}
                title={
                  !headCommit
                    ? "The builder has not saved a version yet"
                    : upToDate
                      ? "The latest version is already live"
                      : inProgress
                        ? "A version is on its way"
                        : live
                          ? "Put the latest version live"
                          : "Build the app and put it live"
                }
              >
                {releasing ? "Starting…" : live ? "Update" : "Publish"}
              </Button>
              {address && live && !paused && (
                <Button asChild variant="ghost" className={cn(ROW_ACTION, "h-8 border border-casuro-dark/10 px-3 text-[13px] hover:border-casuro-dark")}>
                  <a href={address} target="_blank" rel="noreferrer">
                    <ArrowSquareOut />
                    Open
                  </a>
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* What goes out with the app, a tab each: its versions here, and
            whatever else the page was given (its code's history, its
            secrets, who can open it). */}
        <UnderlineTabs
          label="Publish"
          tabs={[{ key: "versions", label: "Versions" }, ...sections]}
          value={tab}
          onChange={onTab}
        >
          {sections.find((section) => section.key === tab)?.content ?? (
            <VersionList
              releases={sorted}
              liveReleaseId={liveReleaseId}
              headCommit={headCommit}
              releasing={releasing}
              onRetry={(commit) => void doRelease(commit)}
              onRestore={setRollingBackTo}
            />
          )}
        </UnderlineTabs>
      </div>

      <AlertDialog open={rollingBackTo !== null} onOpenChange={(open) => !open && setRollingBackTo(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore version {rollingBackTo?.number}?</AlertDialogTitle>
            <AlertDialogDescription>
              The app goes back to that version&apos;s code. Its data stays as it is now.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rollingBack}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={rollingBack}
              onClick={(e) => {
                e.preventDefault();
                void doRollback();
              }}
            >
              {rollingBack ? "Restoring…" : "Restore"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && !releasing && setConfirming(null)}>
        <AlertDialogContent className="sm:max-w-[640px]">
          <AlertDialogHeader>
            <AlertDialogTitle>This update changes what the app keeps</AlertDialogTitle>
            <AlertDialogDescription>
              The builder changed the app&apos;s data since version {live?.number}. After the update, the app keeps
              its records this way.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-[55vh] overflow-y-auto rounded-xl bg-casuro-muted px-4 py-3">
            <DataModelText text={dataModel ?? ""} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={releasing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={releasing}
              onClick={(e) => {
                e.preventDefault();
                void doRelease(confirming?.commit, true);
              }}
            >
              {releasing ? "Starting…" : "Update"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
