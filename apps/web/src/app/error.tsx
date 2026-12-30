"use client";

import Link from "next/link";
import { AuthFrame, GO, QUIET } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <AuthFrame title="Something went wrong">
      <Button variant="casuroDark" onClick={reset} className={GO}>
        Try again
      </Button>
      <Link href="/" className={`${QUIET} mt-1`}>
        Go home
      </Link>
    </AuthFrame>
  );
}
