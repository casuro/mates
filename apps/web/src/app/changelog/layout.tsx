import type { ReactNode } from "react";
import Link from "next/link";
import { MatesMark } from "@/components/auth/auth-frame";

// What is new in Mates for Mac, open to anyone: the Clerk gate
// (convex-client-provider.tsx) and the sidebar (sidebar-root.tsx) step aside
// for it, and crawlers may read it (robots.ts). It says nothing but what is
// in lib/mac-release-notes.json, and is not found while that has no entry.
export default function ChangelogLayout({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-dvh w-full bg-background px-5 pt-10 pb-20 sm:pt-16">
      <div className="mx-auto w-full max-w-[640px]">
        <Link href="/" aria-label="Mates" className="inline-block">
          <MatesMark className="size-10" />
        </Link>
        {children}
      </div>
    </main>
  );
}
