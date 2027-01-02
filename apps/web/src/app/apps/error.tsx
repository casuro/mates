"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

// A query that throws (an app that is gone, or one this person may not
// manage) lands here rather than on the whole app's error page.
export default function AppsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // eslint-disable-next-line no-console -- the error is otherwise lost to the boundary
    console.error(error);
  }, [error]);

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-sm text-center">
        <h2 className="mb-2 text-base font-medium text-casuro-dark">This app could not be opened</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          It may have been deleted, or you may not have access to it.
        </p>
        <div className="flex justify-center gap-2">
          <Button variant="outline" size="sm" onClick={reset}>
            Try again
          </Button>
          <Button asChild variant="casuroDark" size="sm">
            <Link href="/library">Library</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
