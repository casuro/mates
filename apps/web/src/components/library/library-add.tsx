"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AppWindow, Books, GraduationCap, Plus } from "@phosphor-icons/react/ssr";
import { LINE } from "@/components/brand/corners";
import { PlaybooksModal } from "@/components/apps/playbooks-modal";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const ITEM = "h-7 cursor-pointer gap-2.5 rounded-md px-2 text-[13px] text-casuro-dark";
const ICON = "size-4 text-casuro-dark";

/** The "+" of the Library. Without `apps` there are only lessons to make. */
export function LibraryAddMenu({ apps, onApp, onLesson, onPlaybooks }: { apps: boolean; onApp: () => void; onLesson: () => void; onPlaybooks: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Add to Library"
          title="Add to Library"
          className={cn(LINE, "flex size-6 cursor-pointer items-center justify-center text-casuro-dark outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent focus-visible:ring-2 data-[state=open]:bg-sidebar-accent")}
        >
          <Plus className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" sideOffset={6} className="w-40 min-w-0 rounded-xl p-1">
        {apps && (
          <DropdownMenuItem onSelect={onApp} className={ITEM}>
            <AppWindow weight="light" className={ICON} />
            New app
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onLesson} className={ITEM}>
          <GraduationCap weight="light" className={ICON} />
          New lesson
        </DropdownMenuItem>
        {apps && (
          <DropdownMenuItem onSelect={onPlaybooks} className={ITEM}>
            <Books weight="light" className={ICON} />
            Playbooks
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function LibraryAdd({ apps }: { apps: boolean }) {
  const router = useRouter();
  const [playbooks, setPlaybooks] = useState(false);
  return (
    <>
      <LibraryAddMenu apps={apps} onApp={() => router.push("/apps")} onLesson={() => router.push("/library/lessons/new")} onPlaybooks={() => setPlaybooks(true)} />
      {apps && <PlaybooksModal open={playbooks} onOpenChange={setPlaybooks} />}
    </>
  );
}
