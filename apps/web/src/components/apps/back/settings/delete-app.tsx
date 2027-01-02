"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../../convex/_generated/api";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { PANEL } from "@/components/brand/corners";

// Deleting the app, at the foot of the view. The confirmation opens in
// place rather than in a dialog over the turned card: the app's name typed
// out, then the red button.

export function DeleteApp({ app }: { app: AppRecord }) {
  const router = useRouter();
  const appId = asAppId(app._id);
  const remove = useMutation(api.microApps.apps.remove);
  const [confirming, setConfirming] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = confirmText.trim() === app.name;

  useEffect(() => {
    if (confirming) inputRef.current?.focus();
  }, [confirming]);

  const open = () => {
    setConfirmText("");
    setConfirming(true);
  };
  const cancel = () => {
    if (!deleting) setConfirming(false);
  };

  const doDelete = async () => {
    setDeleting(true);
    try {
      await remove({ appId });
      toast.success(`${app.name} deleted`);
      router.push("/library");
    } catch (e) {
      toast.error(errorMessage(e, "Could not delete it."));
      setDeleting(false);
    }
  };

  return (
    <section className={cn(PANEL, "border border-casuro-dark/10 bg-background")}>
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] leading-5 font-medium text-casuro-dark">Delete this app</p>
          <p className="text-[12px] leading-[18px] text-casuro-dark/55">
            Its address, database and files go, for good. Its build history{app.github && " and GitHub repository"} stay{!app.github && "s"}.
          </p>
        </div>
        {!confirming && (
          <button
            type="button"
            onClick={open}
            className="h-8 shrink-0 cursor-pointer rounded-full border border-casuro-dark/10 bg-background px-3.5 text-[13px] font-medium text-destructive transition-colors hover:bg-destructive/5"
          >
            Delete
          </button>
        )}
      </div>

      {/* The confirmation, unfolding under the row. */}
      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
          confirming ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        inert={!confirming}
      >
        <div className="overflow-hidden">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!deleting && matches) void doDelete();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancel();
            }}
            className="flex flex-col gap-2 px-4 pt-1 pb-4 sm:flex-row sm:items-center"
          >
            <input
              ref={inputRef}
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder={`Type ${app.name} to confirm`}
              aria-label="The app's name"
              autoComplete="off"
              spellCheck={false}
              disabled={deleting}
              className="h-9 min-w-0 flex-1 rounded-lg bg-casuro-muted px-3 text-[13px] text-casuro-dark outline-hidden placeholder:text-casuro-dark/40 focus-visible:ring-2 focus-visible:ring-casuro-dark/15"
            />
            <div className="flex shrink-0 items-center justify-end gap-2">
              <button
                type="button"
                onClick={cancel}
                disabled={deleting}
                className="h-8 cursor-pointer rounded-full px-3 text-[13px] font-medium text-casuro-dark/70 transition-colors hover:bg-casuro-muted hover:text-casuro-dark disabled:cursor-default disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deleting || !matches}
                className="h-8 cursor-pointer rounded-full bg-destructive px-3.5 text-[13px] font-medium text-white transition-opacity disabled:cursor-default disabled:opacity-40"
              >
                {deleting ? "Deleting…" : "Delete"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
