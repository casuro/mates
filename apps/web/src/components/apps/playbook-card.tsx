"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAction } from "convex/react";
import { toast } from "sonner";
import { ArrowRight, SealCheck } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { AppCover } from "./app-cover";
import { errorMessage } from "./logic";
import { PRODUCT_NAME } from "@/lib/site";

// A playbook in the library (convex/microApps/playbooks.ts): a finished app
// to start your own from. Drawn as a recent app is on the Apps page: its
// picture, and behind frosted glass on hover what it is, who made it, and
// Casuro's mark when it is one of Casuro's own.

/** A playbook as the library lists it (microApps.playbooks.list). */
export interface Playbook {
  _id: string;
  slug: string;
  title: string;
  about: string;
  coverUrl: string | null;
  official: boolean;
  visibility: "organization" | "public";
  by: string;
  mine: boolean;
  uses: number;
}

/** Casuro's own: the mark, in the brand's blue, beside a playbook's name. */
export function OfficialMark({ className }: { className?: string }) {
  return (
    <SealCheck
      weight="fill"
      role="img"
      aria-label={`Official: made by ${PRODUCT_NAME}`}
      className={cn("shrink-0 text-casuro-blue", className)}
    />
  );
}

/**
 * Starting an app from a playbook: one at a time, then on to the new app.
 * `starting` is the playbook being copied, for its card to say so.
 */
export function useStartPlaybook(organizationId: Id<"organizations"> | null | undefined, notAllowed?: string | null) {
  const router = useRouter();
  const start = useAction(api.microApps.playbooks.start);
  const [starting, setStarting] = useState<string | null>(null);
  const begin = async (playbook: Playbook, mateId?: string | null) => {
    if (!organizationId || starting) return;
    if (notAllowed) {
      toast.error(notAllowed);
      return;
    }
    setStarting(playbook._id);
    try {
      const { appId } = await start({
        organizationId,
        playbookId: playbook._id as Id<"microAppPlaybooks">,
        ...(mateId ? { mateId: mateId as Id<"mates"> } : {}),
      });
      router.push(`/apps/${appId}`);
    } catch (e) {
      toast.error(errorMessage(e, "The playbook could not be started."));
      setStarting(null);
    }
  };
  return { starting, begin };
}

export function PlaybookCard({
  playbook,
  starting,
  disabled,
  onUse,
}: {
  playbook: Playbook;
  /** This one is being copied into a new app. */
  starting: boolean;
  /** Another is: this one waits. */
  disabled: boolean;
  onUse: () => void;
}) {
  const who = playbook.official ? "Official" : playbook.mine ? "Your workspace" : `By ${playbook.by}`;
  return (
    <button
      type="button"
      onClick={onUse}
      disabled={disabled}
      aria-label={`Start from the playbook ${playbook.title}: ${playbook.about}. ${who}.`}
      className={cn(
        "group block min-w-0 cursor-pointer rounded-xl text-left outline-hidden focus-visible:ring-2 focus-visible:ring-casuro-dark/25",
        "disabled:cursor-default",
        disabled && !starting && "opacity-60",
      )}
    >
      <AppCover
        url={playbook.coverUrl}
        name={playbook.title}
        className="text-[16px] transition-shadow duration-200 group-hover:shadow-[0_8px_28px_-14px_rgba(16,18,26,0.3)]"
      >
        <div
          className={cn(
            "absolute inset-0 flex items-end gap-2 rounded-[inherit] bg-background/55 p-2.5 backdrop-blur-md backdrop-saturate-150 transition-opacity duration-200",
            starting
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          <div className="min-w-0 flex-1">
            <span className="flex items-center gap-1 text-[11px] leading-4 font-medium text-casuro-dark/65">
              {starting ? (
                "Making your copy…"
              ) : (
                <>
                  {playbook.official ? <OfficialMark className="size-3.5" /> : null}
                  <span className="truncate">{who}</span>
                </>
              )}
            </span>
            <div className="truncate text-[15px] leading-5 font-medium tracking-tight text-casuro-dark">{playbook.title}</div>
            <div className="truncate text-[11px] leading-4 text-casuro-dark/60">{playbook.about}</div>
          </div>
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-casuro-dark text-casuro-dark-foreground">
            <ArrowRight className="size-3.5" weight="bold" />
          </span>
        </div>
      </AppCover>
    </button>
  );
}
