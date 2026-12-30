"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { CircleNotch } from "@phosphor-icons/react/ssr";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { api } from "../../../../../convex/_generated/api";
import type { GithubForApp } from "../../../../../convex/microApps/github";
import { QUIET_BUTTON, SettingsCard, SettingsRow } from "@/components/settings/kit";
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
import { ConnectGitHubButton, GitHubMark, useGitHub } from "@/components/apps/github-button";
import { errorMessage, shortSha } from "@/components/apps/logic";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { BLOCK } from "@/components/brand/corners";
import { PRODUCT_NAME } from "@/lib/site";

// Where the app's code is on GitHub, above its history:
// the repository,
// the last commit copied to it and when, what went wrong when a copy did
// not go through, and the way to stop copying. Nothing here changes what
// is on GitHub: the repository is the owner's.

const LOGO = (
  <span className={cn(BLOCK, "flex size-9 items-center justify-center bg-casuro-muted")}>
    <GitHubMark className="size-[18px]" />
  </span>
);

export function GitHubSection({ appId }: { appId: string }) {
  const github = useGitHub(appId);
  if (!github || !github.configured) return null;
  return (
    <SettingsCard>
      {github.repo ? (
        <Connected appId={appId} repo={github.repo} />
      ) : (
        <SettingsRow
          media={LOGO}
          title="GitHub"
          description="Keep the app's code, with its whole history, in a private repository of your own."
        >
          <ConnectGitHubButton appId={appId} />
        </SettingsRow>
      )}
    </SettingsCard>
  );
}

type Repo = NonNullable<GithubForApp["repo"]>;

function Connected({ appId, repo }: { appId: string; repo: Repo }) {
  const retry = useMutation(api.microApps.github.retry);
  const disconnect = useMutation(api.microApps.github.disconnect);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"retry" | "disconnect" | null>(null);

  const tryAgain = async () => {
    setBusy("retry");
    try {
      await retry({ appId: asAppId(appId) });
    } catch (e) {
      toast.error(errorMessage(e, "Could not try again."));
    } finally {
      setBusy(null);
    }
  };
  const stop = async () => {
    setBusy("disconnect");
    try {
      await disconnect({ appId: asAppId(appId) });
      setConfirming(false);
      toast.success("Disconnected from GitHub");
    } catch (e) {
      toast.error(errorMessage(e, "Could not disconnect."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <SettingsRow
        media={LOGO}
        title={
          <a href={repo.htmlUrl} target="_blank" rel="noreferrer" className="break-all hover:underline">
            {repo.fullName}
          </a>
        }
        description={<RepoState repo={repo} />}
      >
        {repo.state === "failed" && (
          <Button variant="ghost" className={QUIET_BUTTON} disabled={busy !== null} onClick={() => void tryAgain()}>
            {busy === "retry" ? "Trying…" : "Try again"}
          </Button>
        )}
        <Button variant="ghost" className={QUIET_BUTTON} disabled={busy !== null} onClick={() => setConfirming(true)}>
          Disconnect
        </Button>
      </SettingsRow>

      <AlertDialog open={confirming} onOpenChange={(open) => !open && busy === null && setConfirming(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect GitHub?</AlertDialogTitle>
            <AlertDialogDescription>
              {PRODUCT_NAME} stops copying the app&apos;s code to <span className="break-all">{repo.fullName}</span>. The
              repository stays on GitHub, untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy !== null}
              onClick={(e) => {
                e.preventDefault();
                void stop();
              }}
            >
              {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The mirror's state, in one line under the repository's name. */
function RepoState({ repo }: { repo: Repo }) {
  if (repo.state === "stopped") {
    return <span>Someone changed the code on GitHub. {PRODUCT_NAME} has stopped copying to it.</span>;
  }
  if (repo.state === "queued" || repo.state === "pushing") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <CircleNotch className="size-3 animate-spin" aria-hidden />
        Copying…
      </span>
    );
  }
  if (repo.state === "failed") {
    return <span className="text-destructive">{repo.lastError || "The last copy did not go through."}</span>;
  }
  if (!repo.lastPushedCommit || !repo.lastPushedAt) return <span>Nothing copied yet.</span>;
  const at = new Date(repo.lastPushedAt);
  return (
    <span>
      Last copied <span className="font-mono text-[12px]">{shortSha(repo.lastPushedCommit)}</span>{" "}
      <time dateTime={at.toISOString()} title={at.toLocaleString()}>
        {formatDistanceToNow(at, { addSuffix: true })}
      </time>
    </span>
  );
}
