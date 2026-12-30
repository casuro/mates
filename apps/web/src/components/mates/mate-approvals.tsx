"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { CaretRight } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Item, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemTitle } from "@/components/ui/item";
import { channelName } from "@/components/mate-audit/describe";
import { scopeName } from "../../../convex/lib/mateChannels";
import { approvalsHere, decisionOf, type Answer } from "@/lib/mate-approvals";
import { cn } from "@/lib/utils";
import { OutsideAgentPicture } from "./outside-agent";
import { ScrollText } from "./scroll-text";
import { LEVEL_LABEL, levelMeaning } from "./mate-sharing";

// The owner's approvals, newest first: what a
// mate may not do before its owner says so - share beyond its policy, or
// hand a task to an outside agent. A request is read and answered above
// the prompt of its mate's chat. On any other page a card at the foot of
// the sidebar says in a line that it waits, and opens that chat. Approving
// a share grants it for that requester, scope and channel for a day;
// either answer wakes the mate to carry on. Two show at a time, the rest
// behind "+N more".

type Request = FunctionReturnType<typeof api.mates.approvals.pendingForOwner>[number];

/** Cards shown before the rest fold behind "+N more". */
const SHOWN = 2;

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message.replace(/^.*Error: /, "").replace(/\s*Called by client$/, "") : fallback;
}

function timeLeft(at: number): string {
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60_000));
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.round(minutes / 60)} h left`;
}

/** Where the request was made, for a sentence: the request names no members, so a direct channel is just that. */
function whereOf(request: Request): string {
  if (request.channelType && request.channelType !== "direct") return channelName({ type: request.channelType, name: request.channelName });
  return request.channelType === "direct" ? "a direct channel" : "a channel";
}

/** The newest requests, and the rest behind "+N more". */
function Folded({ requests, card, className }: { requests: Request[]; card: (request: Request) => ReactNode; className: string }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? requests : requests.slice(0, SHOWN);
  return (
    <>
      <ItemGroup className={`my-scroll gap-1.5 overflow-y-auto ${className}`}>{shown.map(card)}</ItemGroup>
      {requests.length > SHOWN && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="w-full cursor-pointer rounded-md px-1 py-0.5 text-left text-[11px] font-medium text-casuro-dark/70 transition-colors hover:text-casuro-dark"
        >
          {expanded ? "Show fewer" : `+${requests.length - shown.length} more`}
        </button>
      )}
    </>
  );
}

/** In the sidebar: the requests of the mates whose chat is not open (`approvalsElsewhere`), each the way to that chat. */
export function SidebarApprovals({ requests }: { requests: Request[] }) {
  if (!requests.length) return null;
  return (
    <div className="space-y-1.5">
      <p className="px-1 text-[11px] font-medium text-muted-foreground">Waiting on you</p>
      <Folded requests={requests} className="max-h-[50vh]" card={(request) => <SidebarCard key={request.approvalId} request={request} />} />
    </div>
  );
}

/** Above the prompt of a mate's chat: what that mate waits on its owner for, answered right there. */
export function ChatApprovals({ mateId, organizationId }: { mateId: Id<"mates">; organizationId: Id<"organizations"> }) {
  const requests = approvalsHere(useQuery(api.mates.approvals.pendingForOwner, { organizationId }), mateId);
  if (!requests.length) return null;
  return (
    <div role="region" aria-label="Waiting on you" className="space-y-1.5">
      <Folded
        requests={requests}
        className="max-h-[55dvh]"
        card={(request) => <ChatCard key={request.approvalId} request={request} lines={requests.length > 1 ? "line-clamp-3" : "line-clamp-6"} />}
      />
    </div>
  );
}

/** Answering a request: the mutation, and which answer is on its way. */
function useAnswer(request: Request) {
  const decide = useMutation(api.mates.approvals.decide);
  const [busy, setBusy] = useState<Answer | null>(null);
  const answer = async (given: Answer): Promise<boolean> => {
    setBusy(given);
    try {
      await decide({ approvalId: request.approvalId, ...decisionOf(given) });
      toast.success(given === "denied" ? "Declined" : request.outsideAgent ? `Sent to ${request.outsideAgent}` : `${request.mateName} can share it for a day`);
      return true;
    } catch (e) {
      toast.error(message(e, "Could not answer"));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, answer };
}

type Choice = { answer: Answer; label: string; busy: string };

const SHARE_CHOICES: Choice[] = [
  { answer: "denied", label: "Decline", busy: "Declining…" },
  { answer: "approved", label: "Approve", busy: "Approving…" },
];
const SEND_CHOICES: Choice[] = [
  { answer: "denied", label: "Don't send", busy: "Declining…" },
  { answer: "always", label: "Always allow", busy: "Sending…" },
  { answer: "approved", label: "Allow once", busy: "Sending…" },
];

/** The answers to a request, "approved" being the filled one. */
function AnswerButtons({ choices, busy, onAnswer }: { choices: Choice[]; busy: Answer | null; onAnswer: (answer: Answer) => void }) {
  return (
    <div className="ml-auto flex flex-wrap justify-end gap-2">
      {choices.map((choice) => (
        <Button
          key={choice.answer}
          type="button"
          variant={choice.answer === "approved" ? "default" : "outline"}
          disabled={busy !== null}
          onClick={() => onAnswer(choice.answer)}
          className={cn(
            "h-8 rounded-full px-3.5 text-[13px]",
            choice.answer === "approved" ? "bg-casuro-dark text-casuro-dark-foreground hover:bg-casuro-dark/90" : "shadow-none",
          )}
        >
          {busy === choice.answer ? choice.busy : choice.label}
        </Button>
      ))}
    </div>
  );
}

function SidebarCard({ request }: { request: Request }) {
  const mate = request.mateName || "your mate";
  return (
    <div role="listitem">
      <Item asChild variant="outline" size="sm" className="gap-2 rounded-lg px-2.5 py-2">
        <Link href={`/mates/${request.mateId}`}>
          <ItemContent className="min-w-0 gap-0.5">
            <ItemTitle className="w-full text-xs leading-snug text-casuro-dark">
              <span className="min-w-0 truncate">
                {request.outsideAgent ? `${mate} asks to send a task` : `${request.requesterName} asks ${mate}`}
              </span>
            </ItemTitle>
            <ItemDescription className="text-[11px] leading-snug">
              {request.outsideAgent ? `to ${request.outsideAgent}` : `to share ${scopeName(request.scope)} (${LEVEL_LABEL[request.level].toLowerCase()})`} · {timeLeft(request.expiresAt)}
            </ItemDescription>
          </ItemContent>
          <CaretRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        </Link>
      </Item>
    </div>
  );
}

/**
 * The whole request on one card: a task a mate would hand to an outside
 * agent, with every word that is sent, or what someone asks the mate to
 * share, in the mate's own words, where, and what approving means.
 */
function ChatCard({ request, lines }: { request: Request; lines: string }) {
  const { busy, answer } = useAnswer(request);
  const mate = request.mateName || "your mate";
  // The plugin's name as it is written (Google Calendar), never lowercased.
  const scope = scopeName(request.scope);
  const level = levelMeaning(request.scope, request.level);
  const title = request.outsideAgent ? `Send this task to ${request.outsideAgent}?` : `${request.requesterName} asks ${mate} to share your ${scope}`;
  // One asked although the agent is always allowed (another person's words, or asked before that): nothing left to allow.
  const choices = !request.outsideAgent ? SHARE_CHOICES : request.outsideAgentAutoSend ? SEND_CHOICES.filter((c) => c.answer !== "always") : SEND_CHOICES;
  const { ref, clipped, expanded, toggle } = useClipped();
  const textId = useId();
  return (
    <Item role="listitem" aria-label={title} variant="outline" size="sm" className="gap-2.5 rounded-2xl px-3.5 py-3">
      <ItemContent className="min-w-0 basis-full gap-0.5">
        <ItemTitle className="w-full items-start gap-2 text-casuro-dark">
          {request.outsideAgent && <OutsideAgentPicture kind={request.outsideAgentKind} size={18} className="mt-px" />}
          <span className="min-w-0 flex-1 break-words">{title}</span>
          <span className="shrink-0 text-xs leading-5 font-normal text-muted-foreground">{timeLeft(request.expiresAt)}</span>
        </ItemTitle>
        {!request.outsideAgent && (
          <ItemDescription className="text-xs">
            {level.title}
            {level.hint ? `: ${level.hint.toLowerCase()}` : ""}
          </ItemDescription>
        )}
      </ItemContent>
      <div className="basis-full">
        {!request.outsideAgent && <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">What {mate} would share</p>}
        {expanded ? (
          <ScrollText id={textId} text={request.detail} className="max-h-[35dvh] text-sm leading-relaxed" />
        ) : (
          <p ref={ref} id={textId} className={`text-sm leading-relaxed break-words whitespace-pre-wrap text-casuro-dark ${lines}`}>
            {/* The few lines there are go to words, not to blank lines. */}
            {request.detail.trim().replace(/\n\s*\n/g, "\n")}
          </p>
        )}
      </div>
      {!request.outsideAgent && (
        <dl className="grid basis-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          {request.ability && (
            <>
              <dt className="text-muted-foreground">To run</dt>
              <dd className="min-w-0 truncate text-casuro-dark">
                <code className="rounded bg-casuro-muted px-1 py-0.5 text-[11px]">{request.ability}</code>
                {request.argKeys.length > 0 && <span className="text-muted-foreground"> with {request.argKeys.join(", ")}</span>}
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">Where</dt>
          <dd className="min-w-0 truncate">
            <Link href={`/mates/channels/${request.channelId}`} className="text-casuro-dark underline-offset-2 hover:underline">
              {whereOf(request)}
            </Link>
          </dd>
          <dt className="text-muted-foreground">If approved</dt>
          <dd className="min-w-0 text-casuro-dark">
            {mate} can share your {scope} at this level with {request.requesterName} in that channel for a day. Declining tells it not to.
          </dd>
        </dl>
      )}
      <ItemFooter className="flex-wrap">
        {(clipped || expanded) && (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={expanded}
            aria-controls={textId}
            className="cursor-pointer rounded-md text-xs font-medium text-casuro-dark/70 transition-colors hover:text-casuro-dark"
          >
            {expanded ? "Show less" : "Show all"}
          </button>
        )}
        <AnswerButtons choices={choices} busy={busy} onAnswer={(given) => void answer(given)} />
      </ItemFooter>
    </Item>
  );
}

/** Whether a clamped text has more than its lines show, at whatever width it is drawn, and opening it. */
function useClipped() {
  const ref = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const observer = new ResizeObserver(() => setClipped(el.scrollHeight > el.clientHeight + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded]);
  return { ref, clipped, expanded, toggle: () => setExpanded((e) => !e) };
}
