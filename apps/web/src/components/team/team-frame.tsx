import type { ReactNode } from "react";
import { EditionMark } from "@/components/edition-mark";
import { cn } from "@/lib/utils";

/** A page that stands alone, as the sign-in page does: the mark, one line, and what there is to do. */
export function TeamFrame({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <main className="grid min-h-[100dvh] w-full place-items-center bg-casuro-muted px-6 py-10 text-foreground">
      <div className={cn("flex w-full flex-col items-center", wide ? "max-w-[380px]" : "max-w-[260px]")}>
        <EditionMark className="size-16" />
        <h1 className="mt-3 mb-5 text-center font-display text-[19px] leading-6 font-medium tracking-[-0.01em]">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** What moves on without an answer. */
export const LATER = "h-9 w-full cursor-pointer rounded-lg text-[13px] text-casuro-dark/60 transition-colors hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none";
