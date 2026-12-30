"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { MATE_PLAYBOOKS } from "../../../convex/mates/playbooks";
import { HAIRLINE, SECTION_LABEL } from "@/components/brand/page-type";
import { cn } from "@/lib/utils";
import { ClipMascot } from "./clip-mascot";
import { CARD } from "@/components/brand/corners";

// Mates off the shelf (convex/mates/playbooks.ts), as Home offers them to
// an account with no mate: three cards, each a small face, a name and a
// line on what it does; the card itself makes the mate and opens its page.
export function MatePlaybooks({
  organizationId,
}: {
  /** The account the mate is made in. */
  organizationId: Id<"organizations">;
}) {
  const router = useRouter();
  const take = useMutation(api.mates.index.createFromPlaybook);
  const [taking, setTaking] = useState<string | null>(null);

  const add = async (playbookId: string) => {
    setTaking(playbookId);
    try {
      const mateId = await take({
        organizationId,
        playbookId,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        locale: navigator.language,
        acceptLanguage: navigator.languages.join(","),
      });
      router.push(`/mates/${mateId}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not add the mate");
      setTaking(null);
    }
  };

  return (
    <ul className="grid gap-3 sm:grid-cols-3">
      {MATE_PLAYBOOKS.map((playbook) => (
        <li key={playbook.id} className="flex min-w-0">
          {/* Home's own mate card (app/(home)/page.tsx): a muted sheet,
              a small face beside the name, a line on what it
              does, and a ruled mono row at its foot. The whole card adds
              the mate. */}
          <button
            type="button"
            disabled={taking !== null}
            onClick={() => void add(playbook.id)}
            className={cn(CARD, "group flex min-h-[164px] w-full min-w-0 cursor-pointer flex-col bg-casuro-muted p-4 text-left outline-hidden transition-colors hover:bg-casuro-muted-strong focus-visible:ring-2 focus-visible:ring-casuro-dark/20 disabled:cursor-default disabled:opacity-60")}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <ClipMascot character={playbook.character} size={30} live={false} label={playbook.name} />
              <span className="truncate font-display text-[17px] leading-[1.2] font-medium tracking-[-0.01em] text-casuro-dark">
                {playbook.name}
              </span>
            </span>
            <span className="mt-2.5 mb-4 line-clamp-2 text-[13px] leading-relaxed text-casuro-dark/60">{playbook.tagline}</span>
            <span className={cn("mt-auto flex items-baseline justify-between gap-2 border-t pt-2.5", HAIRLINE, SECTION_LABEL)}>
              <span className="text-casuro-dark/50">Starter</span>
              <span>{taking === playbook.id ? "Adding..." : "Add mate"}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
