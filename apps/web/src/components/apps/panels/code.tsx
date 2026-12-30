"use client";

import { CommitPage } from "@/components/apps/back/code/commit-list";
import { GitHubSection } from "@/components/apps/back/code/github-section";
import { useGitHub } from "@/components/apps/github-button";
import type { AppRecord } from "@/components/apps/types";

// The app's history: one commit per builder turn that changed files,
// newest first, grouped by day. Above
// it, where the code is on the owner's GitHub, once they have put it there;
// the commits already copied there link to it.

export function CodePanel({ app }: { app: AppRecord }) {
  const repo = useGitHub(app._id)?.repo;
  const github = repo?.lastPushedCommit ? { htmlUrl: repo.htmlUrl, lastPushedCommit: repo.lastPushedCommit } : null;
  return (
    <div className="space-y-6">
      <GitHubSection appId={app._id} />
      {/* The rows' own padding is pulled out, so their words line up with
          the page's left edge. */}
      <div className="-mx-3">
        <CommitPage appId={app._id} cursor={undefined} prevAt={null} github={github} />
      </div>
    </div>
  );
}
