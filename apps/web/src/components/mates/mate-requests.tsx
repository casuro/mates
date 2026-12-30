"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Item, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// Requests: the
// cards for questions a person's own mates put to them, at the foot of the
// mates sidebar beside the approvals, answered right there; and the line of
// progress for what a mate asked other people, above its chat's composer.

type Waiting = FunctionReturnType<typeof api.mates.requests.waitingOnMe>[number];
type Asked = FunctionReturnType<typeof api.mates.requests.forMate>[number];

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message.replace(/^.*Error: /, "").replace(/\s*Called by client$/, "") : fallback;
}

function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/** The questions the signed-in person's mates are waiting on them for, or nothing when there are none. */
export function SidebarRequests({ organizationId }: { organizationId: Id<"organizations"> }) {
  const waiting = useQuery(api.mates.requests.waitingOnMe, { organizationId });
  if (!waiting?.length) return null;
  return (
    <div className="space-y-1.5">
      <p className="px-1 text-[11px] font-medium text-muted-foreground">Your mates ask you</p>
      <ItemGroup className="max-h-[50vh] gap-1.5 overflow-y-auto">
        {waiting.map((request) => (
          <WaitingCard key={request.requestId} request={request} />
        ))}
      </ItemGroup>
    </div>
  );
}

function WaitingCard({ request }: { request: Waiting }) {
  const answer = useMutation(api.mates.requests.answerAsOwner);
  const now = useMinuteClock();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await answer({ requestId: request.requestId, answer: text.trim() });
      toast.success(`${request.mateName} has your answer`);
      setText("");
    } catch (e) {
      toast.error(message(e, "Could not send"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Item role="listitem" variant="outline" size="sm" className="gap-2 rounded-lg px-2.5 py-2">
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="w-full text-xs leading-snug text-casuro-dark">
          <span className="min-w-0 truncate">
            {request.from} asked {request.mateName}
          </span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none text-[11px] leading-snug whitespace-pre-wrap">{request.question}</ItemDescription>
        <Link href={`/mates/${request.mateId}`} className="text-[11px] text-muted-foreground underline-offset-2 hover:text-casuro-dark hover:underline">
          {ago(request.askedAt, now)} · open the chat
        </Link>
      </ItemContent>
      <ItemFooter className="flex-col items-stretch gap-1.5">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Your answer"
          rows={2}
          className="min-h-0 resize-none rounded-md bg-background px-2 py-1.5 text-xs shadow-none"
        />
        <Button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void send()}
          className="h-7 w-full rounded-full bg-casuro-dark px-2 text-xs text-casuro-dark-foreground hover:bg-casuro-dark/90"
        >
          {busy ? "Sending…" : "Answer"}
        </Button>
      </ItemFooter>
    </Item>
  );
}

/** The time, moved on each minute: what "an hour after it closed" and "5 min ago" are measured against. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** How long a closed request stays in the strip after it closed. */
const SHOW_CLOSED_MS = 60 * 60 * 1000;

/**
 * What a mate asked other people, newest first, while it is open and for an
 * hour after: one line each, with the steps it went through. The answer
 * itself arrives as the mate's message in the chat.
 */
export function RequestProgress({ mateId }: { mateId: Id<"mates"> }) {
  const asked = useQuery(api.mates.requests.forMate, { mateId, limit: 5 });
  const now = useMinuteClock();
  const shown = (asked ?? []).filter((r) => r.outcome === null || now - r.updatedAt < SHOW_CLOSED_MS).slice(0, 3);
  if (shown.length === 0) return null;
  return (
    <ul aria-label="What this mate asked" className="mb-2 space-y-1">
      {shown.map((request) => (
        <li key={request.requestId}>
          <Link
            href={`/mates/channels/${request.channelId}`}
            title={request.question}
            className="flex items-center gap-2 rounded-lg bg-casuro-muted px-3 py-2 text-xs text-casuro-dark transition-colors hover:bg-casuro-muted/70"
          >
            <span className="min-w-0 flex-1 truncate">
              Asked {request.person} <span className="text-muted-foreground">via {request.mate}</span>
            </span>
            <Steps request={request} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Sent, Received, Asked, Seen, Answered: the steps reached so far, the last one in ink. */
function Steps({ request }: { request: Asked }) {
  const steps: string[] = ["Sent"];
  if (request.state !== "submitted") steps.push("Received");
  if (request.waitingOn === "owner") steps.push(`Asked ${request.person}`, ...(request.seen ? [`Seen by ${request.person}`] : []));
  if (request.waitingOn === "asker") steps.push("Needs your reply");
  if (request.waitingOn === "child") steps.push("Asking another mate");
  if (request.outcome !== null) steps.push(request.state === "completed" ? "Answered" : request.outcome);
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
      {steps.map((step, i) => (
        <span key={i} className={cn("whitespace-nowrap", i === steps.length - 1 && "font-medium text-casuro-dark")}>
          {i > 0 && <span className="mr-1.5 text-muted-foreground/50">›</span>}
          {step}
        </span>
      ))}
    </span>
  );
}
