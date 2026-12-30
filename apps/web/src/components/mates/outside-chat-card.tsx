"use client";

import { useEffect, useId, useState } from "react";
import { makeAssistantDataUI, type ThreadMessageLike } from "@assistant-ui/react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { CaretDown } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { StateBadge, type BadgeTone } from "@/components/ui/state-badge";
import { outsideCardPlaces } from "@/lib/mate-chat/outside-cards";
import { formatElapsed } from "@/lib/mate-chat/tool-facts";
import { cn } from "@/lib/utils";
import { ScrollText } from "./scroll-text";
import { OutsideAgentPicture, jobLabel, type JobState } from "./outside-agent";

// A job a mate gave an agent outside Casuro, live, where it was asked for
// (docs/mcp-server.md, "Outside agents"): who has it, what it is and how it
// is going; a click opens every word sent and what came back. Until its
// owner says yes it is an approval above the prompt (./mate-approvals), and
// there is no card. What an agent sent is shown as plain text, never
// rendered: it is not Casuro's, nor the mate's.

type Job = NonNullable<FunctionReturnType<typeof api.mates.outsideAgents.job>>;

const TONE: Record<JobState, BadgeTone> = {
  submitted: "blue",
  working: "blue",
  completed: "green",
  rejected: "orange",
  failed: "red",
  canceled: "quiet",
};

/** How long since `from`, counted each second. */
function Elapsed({ from }: { from: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="shrink-0 tabular-nums">{formatElapsed(Math.max(0, Math.floor((now - from) / 1000)))}</span>;
}

function OutsideCard({ approvalId }: { approvalId: Id<"mateApprovalRequests"> }) {
  const job = useQuery(api.mates.outsideAgents.job, { approvalId });
  // Not sent (yet), or gone with its agent: the words around it still stand.
  return job ? <OutsideCardFace job={job} approvalId={approvalId} /> : null;
}

function OutsideCardFace({ job, approvalId }: { job: Job; approvalId: Id<"mateApprovalRequests"> }) {
  const [open, setOpen] = useState(false);
  const details = useId();
  return (
    <div className="mt-4 mb-2 w-full max-w-[440px] rounded-2xl bg-casuro-muted">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? details : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full cursor-pointer items-start gap-3 rounded-2xl px-3.5 py-3 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-casuro-dark/25"
      >
        <OutsideAgentPicture kind={job.agentKind} size={22} className="mt-px" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-3 text-[14px] leading-6 text-casuro-dark">
            <span className="min-w-0 flex-1 truncate font-medium">{job.agentName}</span>
            <span aria-live="polite" className="flex shrink-0">
              <StateBadge tone={TONE[job.state]}>{jobLabel(job.state, job.agentKind)}</StateBadge>
            </span>
            {job.state === "working" && (
              <span className="-ml-1.5 text-[12px] text-casuro-dark/60">
                <Elapsed from={job.claimedAt ?? job.createdAt} />
              </span>
            )}
          </span>
          <span className={cn("text-[13px] leading-5 text-casuro-dark/70", open ? "hidden" : "block truncate")}>{job.title}</span>
          {job.why && !open && <span className="mt-0.5 line-clamp-2 text-[12px] leading-[18px] break-words text-casuro-dark/60">{job.why}</span>}
        </span>
        <CaretDown aria-hidden className={cn("mt-1.5 size-3 shrink-0 text-casuro-dark/45 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      {open && (
        <div id={details}>
          <OutsideDetails approvalId={approvalId} />
        </div>
      )}
    </div>
  );
}

/** The whole brief and what came back, read only once the card is opened. */
function OutsideDetails({ approvalId }: { approvalId: Id<"mateApprovalRequests"> }) {
  const texts = useQuery(api.mates.outsideAgents.jobTexts, { approvalId });
  if (!texts) return <div className="h-10" aria-busy="true" />;
  return (
    <div className="space-y-3 px-3.5 pb-3.5">
      <Text title="Task" text={texts.brief} />
      {texts.result !== undefined && <Text title="Result" text={texts.result} />}
      {texts.reason !== undefined && <Text title="Reason" text={texts.reason} />}
    </div>
  );
}

function Text({ title, text }: { title: string; text: string }) {
  return (
    <section>
      <p className="mb-0.5 text-[11px] font-medium text-casuro-dark/60">{title}</p>
      <ScrollText text={text} className="max-h-72 text-[13px] leading-5" />
    </section>
  );
}

export const OutsideChatCard = makeAssistantDataUI<{ approvalId: string }>({
  name: "outside",
  render: function OutsideCardPart({ data }) {
    return <OutsideCard approvalId={data.approvalId as Id<"mateApprovalRequests">} />;
  },
});

/** The mate's thread with each job's card under the message that asked for it. */
export function withOutsideCards(list: ThreadMessageLike[]): ThreadMessageLike[] {
  const places = outsideCardPlaces(list as Parameters<typeof outsideCardPlaces>[0]);
  if (places.size === 0) return list;
  return list.map((message, i) => {
    const jobs = places.get(i);
    if (!jobs || typeof message.content === "string") return message;
    return { ...message, content: [...message.content, ...jobs.map((approvalId) => ({ type: "data-outside" as const, data: { approvalId } }))] };
  });
}
