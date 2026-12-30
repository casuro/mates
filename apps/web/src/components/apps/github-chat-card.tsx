"use client";

import { makeAssistantDataUI, type ThreadMessageLike } from "@assistant-ui/react";
import { ConnectGitHubButton, GitHubMark, useGitHub } from "@/components/apps/github-button";

// The builder's put_code_on_github, drawn in its chat:
// not connected, a small card carrying the same
// Connect GitHub button as the page's header; connected, one line linking
// to the repository. It is drawn whether or not the builder's working is
// shown, since it is something for the owner to do, so the call is turned
// into a part of its own rather than drawn as one of the tool rows.

export const GITHUB_TOOL = "put_code_on_github";

interface GitHubCardData {
  appId: string;
}

export const GitHubChatCard = makeAssistantDataUI<GitHubCardData>({
  name: "github",
  render: function GitHubCard({ data }) {
    const github = useGitHub(data.appId);
    if (!github || !github.configured) return null;
    if (github.repo) {
      return (
        <div className="my-1.5 flex items-center gap-2 text-[13px] text-casuro-dark/70">
          <GitHubMark />
          <span className="min-w-0">
            The code is on GitHub:{" "}
            <a href={github.repo.htmlUrl} target="_blank" rel="noreferrer" className="break-all text-casuro-dark underline decoration-casuro-dark/25 underline-offset-2 hover:decoration-casuro-dark/60">
              {github.repo.fullName}
            </a>
          </span>
        </div>
      );
    }
    return (
      <div className="my-1.5 flex items-start gap-2.5 rounded-xl bg-casuro-muted px-3 py-2.5">
        <GitHubMark className="mt-0.5 size-4" />
        <div className="min-w-0">
          <div className="text-[13px] leading-5 font-medium text-casuro-dark">Put the code in your GitHub</div>
          <div className="text-[12px] leading-[18px] text-casuro-dark/55">A private repository, updated after every change.</div>
          <ConnectGitHubButton appId={data.appId} className="mt-2.5 w-fit border-transparent bg-background hover:bg-background/70" />
        </div>
      </div>
    );
  },
});

/** The builder's put_code_on_github calls in a projected thread, each turned into the card's part. */
export function withGitHubCards(list: ThreadMessageLike[], appId: string): ThreadMessageLike[] {
  return list.map((message) => {
    if (message.role !== "assistant" || typeof message.content === "string") return message;
    if (!message.content.some((part) => part.type === "tool-call" && part.toolName === GITHUB_TOOL)) return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "tool-call" && part.toolName === GITHUB_TOOL
          ? { type: "data-github" as const, data: { appId } satisfies GitHubCardData }
          : part,
      ),
    };
  });
}
