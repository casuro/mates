"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ArrowUpRight, CaretRight } from "@phosphor-icons/react/ssr";
import { api } from "../../../../../convex/_generated/api";
import { QUIET_BUTTON } from "@/components/settings/kit";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { GitHubMark } from "@/components/apps/github-button";
import { shortSha } from "@/components/apps/logic";
import type { AppCommit } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { BLOCK } from "@/components/brand/corners";

type CommitsPage = AppCommit[] | { page: AppCommit[]; continueCursor?: string | null; isDone?: boolean };

/** The query answers a page; read it whether it comes bare or wrapped with a cursor. */
function readPage(result: CommitsPage): { commits: AppCommit[]; next: string | null } {
  if (Array.isArray(result)) return { commits: result, next: null };
  const next = !result.isDone && result.continueCursor ? result.continueCursor : null;
  return { commits: result.page, next };
}

/** The calendar day a time falls on, in the viewer's zone, to group by. */
function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** A day heading: Today, Yesterday, or the date (with the year once it is not this year). */
function dayLabel(at: number): string {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === dayKey(now.getTime())) return "Today";
  if (dayKey(at) === dayKey(yesterday.getTime())) return "Yesterday";
  const d = new Date(at);
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Where the app's code is on GitHub, for linking the commits that are there. */
export interface CommitsOnGitHub {
  htmlUrl: string;
  /** The newest commit copied there: it and everything older is on GitHub. */
  lastPushedCommit: string;
}

/**
 * One page of the history (30 versions), newest first. "Show older" opens
 * the next page below it; each page knows the time of the version above it
 * so a day that runs across two pages keeps one heading.
 */
export function CommitPage({
  appId,
  cursor,
  prevAt,
  github = null,
  above = false,
}: {
  appId: string;
  cursor: string | undefined;
  prevAt: number | null;
  github?: CommitsOnGitHub | null;
  /** The page above reached the newest commit on GitHub, so all of this one is there. */
  above?: boolean;
}) {
  const [showOlder, setShowOlder] = useState(false);
  const result = useQuery(
    api.microApps.apps.commits,
    cursor === undefined ? { appId: asAppId(appId) } : { appId: asAppId(appId), cursor },
  ) as CommitsPage | undefined;

  if (result === undefined) return <CommitsLoading />;
  const { commits, next } = readPage(result);
  if (commits.length === 0 && cursor === undefined) {
    return <p className="py-10 text-center text-[13px] text-casuro-dark/55">No changes yet.</p>;
  }
  const lastAt = commits.length > 0 ? commits[commits.length - 1].at : prevAt;
  // The history is newest first: from the last commit copied down, every
  // row is on GitHub.
  const pushedAt = github ? commits.findIndex((c) => c.sha === github.lastPushedCommit) : -1;
  const onGitHub = (i: number) => Boolean(github) && (above || (pushedAt >= 0 && i >= pushedAt));

  return (
    <>
      {commits.map((c, i) => {
        const above = i === 0 ? prevAt : commits[i - 1].at;
        const newDay = above === null || dayKey(above) !== dayKey(c.at);
        return (
          <div key={c._id}>
            {newDay && (
              <h3 className={cn("px-3 pb-1.5 font-mono text-[11px] leading-4 text-casuro-dark/75", above !== null && "pt-5")}>
                {dayLabel(c.at)}
              </h3>
            )}
            <CommitRow commit={c} githubUrl={github && onGitHub(i) ? `${github.htmlUrl}/commit/${c.sha}` : null} />
          </div>
        );
      })}
      {next &&
        (showOlder ? (
          <CommitPage
            appId={appId}
            cursor={next}
            prevAt={lastAt}
            github={github}
            above={above || pushedAt >= 0}
          />
        ) : (
          <div className="flex justify-center pt-5">
            <Button variant="ghost" className={QUIET_BUTTON} onClick={() => setShowOlder(true)}>
              Show older
            </Button>
          </div>
        ))}
    </>
  );
}

/** One saved version: its message and when; opened, the rest of the message and the files it touched. */
function CommitRow({ commit, githubUrl }: { commit: AppCommit; githubUrl: string | null }) {
  const [open, setOpen] = useState(false);
  const [title, ...rest] = commit.message.split("\n");
  const body = rest.join("\n").trim();
  const time = new Date(commit.at);

  return (
    <div className={cn(BLOCK, "transition-colors duration-150", open ? "bg-casuro-muted" : "hover:bg-casuro-muted/60")}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
      >
        <CaretRight
          weight="regular"
          className={cn(
            "mt-[3px] size-3.5 shrink-0 text-casuro-dark/40 transition-transform duration-200",
            open && "rotate-90",
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
          <span className="min-w-0 flex-1 break-words text-[13px] text-casuro-dark">{title}</span>
          <span className="flex shrink-0 items-baseline gap-3 font-mono text-[11px] text-casuro-dark/75">
            <span>{commit.files.length === 1 ? "1 file" : `${commit.files.length} files`}</span>
            <span className="font-mono text-[11px]">{shortSha(commit.sha)}</span>
            <time dateTime={time.toISOString()} title={time.toLocaleString()} className="w-[4.5rem] text-right">
              {time.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
            </time>
          </span>
        </span>
      </button>
      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-200 ease-out",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-3 pb-3 pl-9 pr-3">
            {body && <p className="whitespace-pre-wrap break-words text-[13px] text-casuro-dark/70">{body}</p>}
            {commit.files.length > 0 && (
              <ul className="space-y-1 font-mono text-[11.5px]">
                {commit.files.map((path) => (
                  <FilePath key={path} path={path} />
                ))}
              </ul>
            )}
            {githubUrl && (
              <a
                href={githubUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-[12px] text-casuro-dark/55 transition-colors hover:text-casuro-dark"
              >
                <GitHubMark className="size-3" />
                See this version on GitHub
                <ArrowUpRight className="size-3" aria-hidden />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A file's path, the folder quiet and the name plain, so the eye finds the name. */
function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/");
  const folder = cut >= 0 ? path.slice(0, cut + 1) : "";
  const name = cut >= 0 ? path.slice(cut + 1) : path;
  return (
    <li className="break-all">
      <span className="text-casuro-dark/45">{folder}</span>
      <span className="text-casuro-dark">{name}</span>
    </li>
  );
}

/** A few rows' worth of grey while a page loads. */
function CommitsLoading() {
  return (
    <div className="space-y-2 px-3 py-2">
      <Skeleton className="h-3 w-16" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className={cn(BLOCK, "h-9 w-full")} />
      ))}
    </div>
  );
}
