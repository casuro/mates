"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useMutation } from "convex/react";
import { CircleNotch } from "@phosphor-icons/react/ssr";
import { api } from "../../../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { appsDomain, errorMessage, handoffRedirect, parseSpace } from "@/components/apps/logic";
import { PRODUCT_NAME } from "@/lib/site";

// The sign-in handoff for a private app or a builder's preview.
// The gateway sends a visitor without its cookie here, naming the
// space and the state it set in a cookie on the app's host; the app's root
// layout has already made them sign in with Clerk. This asks the platform
// for a one-time code for this person, this app and this space, bound to
// that state so only the browser that started the sign-in can redeem it, and
// hands it to the gateway's callback with the page they were after - but
// only a page on that space's own host, so this page cannot be used to send
// anyone elsewhere.

export default function OpenAppPage() {
  const { slug } = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const issueHandoff = useMutation(api.microApps.access.issueHandoff);
  const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(false);

  const returnParam = searchParams.get("return");
  const space = parseSpace(searchParams.get("space"));
  const state = searchParams.get("state") ?? "";
  // NEXT_PUBLIC_ values are inlined at build time, so this is fixed per deployment.
  const domain = appsDomain();
  // A link without a state (or with a space we do not know) did not come from
  // the gateway's sign-in; the platform would refuse it, so say so plainly.
  const linkProblem = !space || !state ? "This sign-in link is incomplete. Open the app's address again." : null;
  const shown = !domain ? "Apps are not set up here." : (linkProblem ?? problem);

  useEffect(() => {
    // One code per visit: a second would only expire unused.
    if (started.current || !domain || !space || !state) return;
    started.current = true;
    issueHandoff({ slug, space, state })
      .then(({ callbackUrl }: { callbackUrl: string }) => {
        const target = handoffRedirect(callbackUrl, returnParam, slug, domain, space);
        if (!target) {
          setProblem("This app's address is not set up correctly.");
          return;
        }
        window.location.replace(target);
      })
      .catch((e: unknown) => {
        setProblem(errorMessage(e, "You cannot open this app."));
      });
  }, [issueHandoff, slug, space, state, returnParam, domain]);

  return (
    <div className="flex min-h-svh flex-1 items-center justify-center p-6">
      {shown ? (
        <div className="max-w-sm text-center">
          <h1 className="mb-2 text-base font-medium text-casuro-dark">This app could not be opened</h1>
          <p className="mb-1 text-sm text-muted-foreground">{shown}</p>
          <p className="mb-5 text-sm text-muted-foreground">
            {space === "preview"
              ? "Only the people who manage this app can open its preview."
              : "If you should have access, ask the person who shared it to add the email you signed in with."}
          </p>
          <Button asChild variant="outline" size="sm">
            <Link href="/">Go to {PRODUCT_NAME}</Link>
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <CircleNotch className="size-4 animate-spin" />
          Opening the app…
        </div>
      )}
    </div>
  );
}
