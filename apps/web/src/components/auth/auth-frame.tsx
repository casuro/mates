import type { ComponentProps, ReactNode } from "react";
import Image from "next/image";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// What every page before the app is drawn with: signing in, the organization
// step, an invitation gone wrong. The open source version's own sign-in pages
// look the same.

/** The Mates mark. */
export function MatesMark({ className }: { className?: string }) {
  return <Image src="/mates-icon.png" alt="" width={128} height={128} priority className={cn("rounded-[22%]", className)} />;
}

/** A page that stands alone: the mark, or the `face` it is about, one line, and what there is to do. */
export function AuthFrame({ title, face, children }: { title: string; face?: ReactNode; children?: ReactNode }) {
  return (
    <main className="grid min-h-[100dvh] w-full place-items-center bg-casuro-muted px-6 py-10 text-foreground">
      <div className="flex w-full max-w-[260px] flex-col items-center">
        {face ?? <MatesMark className="size-16" />}
        <h1 aria-live="polite" className="mt-3 mb-5 text-center font-[family-name:var(--font-schibsted)] text-[19px] leading-6 font-medium tracking-[-0.01em]">
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

export function AuthInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <Input className={cn("rounded-lg bg-background text-[14px] shadow-none md:text-[14px]", className)} {...props} />;
}

/** What went wrong, under the field it went wrong in. */
export function Refused({ children }: { children?: ReactNode }) {
  return children ? (
    <p role="alert" className="px-0.5 text-[13px] leading-5 text-destructive">
      {children}
    </p>
  ) : null;
}

/** One line under the title, for a page with nothing to fill in. */
export function AuthLine({ children }: { children: ReactNode }) {
  return <p className="text-center text-[14px] leading-5 text-casuro-dark/60">{children}</p>;
}

/** The page's one button. */
export const GO = "w-full rounded-lg";

/** The other ways on, under it. */
export const QUIET =
  "flex h-9 w-full cursor-pointer items-center justify-center rounded-lg text-[13px] text-casuro-dark/60 transition-colors hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none";
