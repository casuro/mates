"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import {
  ArrowClockwise,
  Check,
  Copy,
  CircleNotch,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PRODUCT_NAME } from "@/lib/site";

// Connecting Telegram. One link for the person, not one per mate: all of
// their mates arrive as a row of buttons in the chat, and tapping a name
// switches which one is listening (convex/mates/telegram.ts). So there is
// nothing to choose here, and nothing to redo when they make another mate.
//
// The code is shown as a QR because the person is usually at a desk and
// Telegram is usually on their phone. The same link sits under it for
// whoever is already on the device they want to chat from.

/** Codes last fifteen minutes; offer a fresh one a little before that. */
const STALE_AFTER_MS = 13 * 60 * 1000;

export function TelegramLinkDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: Id<"organizations">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const config = useQuery(api.mates.telegram.config, open ? {} : "skip");
  const status = useQuery(
    api.mates.telegram.status,
    open ? { organizationId } : "skip",
  );
  const startLink = useMutation(api.mates.telegram.startLink);
  const unlink = useMutation(api.mates.telegram.unlink);

  const [url, setUrl] = useState<string | null>(null);
  const [issuedAt, setIssuedAt] = useState(0);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const asked = useRef(false);

  const issue = useCallback(async () => {
    setBusy(true);
    try {
      const link = await startLink({ organizationId });
      setUrl(link.url);
      setIssuedAt(Date.now());
      setStale(false);
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message.replace(/^.*Error: /, "")
          : "Could not make a link",
      );
    } finally {
      setBusy(false);
    }
  }, [organizationId, startLink]);

  // A code the moment the dialog opens, so the QR is there to scan rather
  // than behind a button. Asked once per opening, and off the effect's own
  // tick so opening does not cascade a render.
  useEffect(() => {
    if (!open || asked.current) return;
    if (!status || status.linked || !config?.configured) return;
    asked.current = true;
    const id = setTimeout(() => void issue(), 0);
    return () => clearTimeout(id);
  }, [open, status, config, issue]);

  // A code outlives the dialog being left open, so say so rather than
  // showing a square that will fail when someone finally scans it.
  useEffect(() => {
    if (!issuedAt) return;
    const id = setTimeout(() => setStale(true), STALE_AFTER_MS);
    return () => clearTimeout(id);
  }, [issuedAt]);

  // Opening again starts clean: a new code, nothing copied.
  const setOpen = (next: boolean) => {
    if (!next) {
      asked.current = false;
      setUrl(null);
      setCopied(false);
      setStale(false);
    }
    onOpenChange(next);
  };

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy the link");
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await unlink({ organizationId });
      toast.success("Telegram disconnected");
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not disconnect",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* max-w-md, not sm: the link is 330px wide at this font and sm left
          it 280px, so it always ellipsised - and the part it cut was the
          code, the one part worth reading. md gives it 344px. */}
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Telegram</DialogTitle>
          <DialogDescription>
            {status?.linked
              ? "Your mates are in Telegram. Tap a name in the chat to switch between them."
              : "Scan with your phone, then press Start. All of your mates arrive as buttons you can tap between."}
          </DialogDescription>
        </DialogHeader>

        {config && !config.configured ? (
          <p className="rounded-lg bg-casuro-muted px-3 py-2.5 text-[13px] text-muted-foreground">
            Telegram is not switched on for {PRODUCT_NAME} yet. An admin needs to
            finish setting it up.
          </p>
        ) : status?.linked ? (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-casuro-muted px-3 py-2.5">
            <span className="text-[13px] text-casuro-dark">
              {status.activeMateName
                ? `${status.activeMateName} is listening`
                : "Connected"}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void disconnect()}
              className="shrink-0 cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-destructive"
            >
              Disconnect
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4">
            <div className="flex size-[188px] items-center justify-center rounded-2xl border bg-background p-3">
              {url && !stale ? (
                <QRCodeSVG
                  value={url}
                  size={160}
                  // The mark reads as ours rather than as a default black
                  // square, and still clears the contrast a scanner needs.
                  fgColor="#1A1A1A"
                  bgColor="#FFFFFF"
                  level="M"
                  marginSize={0}
                />
              ) : (
                <CircleNotch className="size-5 animate-spin text-muted-foreground" />
              )}
            </div>

            {stale ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void issue()}
                className="flex cursor-pointer items-center gap-1.5 text-[13px] font-medium text-casuro-dark hover:underline"
              >
                <ArrowClockwise className="size-3.5" />
                This code expired. Get a new one
              </button>
            ) : (
              // Full width, not the QR's: the link is longer than the code is
              // wide, and an ellipsis in the middle of a URL is worse than a
              // wider pill. The text is centered, which is the fix - it sat
              // flush left in a pill while everything around it was centered.
              <div className="flex w-full items-center gap-2 rounded-full bg-casuro-muted py-1.5 pr-1.5 pl-3.5">
                <a
                  href={url ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 flex-1 truncate text-center text-[12px] text-casuro-dark hover:underline"
                >
                  {url ?? "Making a link…"}
                </a>
                <button
                  type="button"
                  onClick={() => void copy()}
                  disabled={!url}
                  aria-label="Copy link"
                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-casuro-dark/10 hover:text-casuro-dark"
                >
                  {copied ? (
                    <Check className="size-3.5 text-casuro-green" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                </button>
              </div>
            )}

            <p className="text-center text-[11px] text-muted-foreground">
              Already on this device? Open the link instead.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
