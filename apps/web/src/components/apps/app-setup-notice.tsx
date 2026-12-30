"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { errorMessage } from "./logic";
import { asAppId } from "./use-app";

// Shown under an app's bar when making its machine, database or files
// failed (provisionError). Until setup succeeds the builder has no sandbox
// and nothing can be released, and nothing retries on its own, so the
// owner sees why and can try again.
export function AppSetupNotice({ appId, error }: { appId: string; error: string | undefined }) {
  const retry = useMutation(api.microApps.apps.retrySetup);
  const [retrying, setRetrying] = useState(false);
  if (!error) return null;

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await retry({ appId: asAppId(appId) });
    } catch (e) {
      toast.error(errorMessage(e, "Could not retry."));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      role="alert"
      className="flex shrink-0 flex-col gap-2 bg-casuro-orange/15 px-4 py-2.5 text-[13px] text-casuro-dark sm:flex-row sm:items-center sm:gap-4"
    >
      <p className="min-w-0 flex-1">
        <span className="font-medium">This app could not be set up.</span>{" "}
        <span className="break-words text-casuro-dark/70">{error}</span>
      </p>
      <Button
        variant="casuroDark"
        size="sm"
        className="h-7 shrink-0 self-start rounded-full sm:self-auto"
        onClick={handleRetry}
        disabled={retrying}
      >
        {retrying ? "Retrying…" : "Try again"}
      </Button>
    </div>
  );
}
