import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// An app's cover: the picture of its first page that the builder's sandbox
// takes after each saved version (microApps.cover), cut to a link preview's
// shape. Before there is one (a new app, nothing built yet) the same shape
// holds the app's initial on a quiet field, so a grid of apps keeps its
// rhythm.
export function AppCover({
  url,
  name,
  className,
  children,
}: {
  url: string | null | undefined;
  name: string;
  className?: string;
  /** Drawn over the picture, inside its rounded frame (a card's details on hover). */
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        // The thinnest line a screen draws: half a pixel where it can.
        // Its own layer (isolate), and the picture rounded itself: a child
        // that blurs what is behind it (a card's details on hover) makes
        // Chrome stop cutting the picture to the frame's corners.
        "relative isolate aspect-[1200/630] overflow-hidden rounded-xl border-[0.5px] border-casuro-dark/20 bg-casuro-muted",
        className,
      )}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a picture from file storage, at an address that changes with every version
        <img src={url} alt="" loading="lazy" decoding="async" className="size-full rounded-[inherit] object-cover object-top" />
      ) : (
        <div
          aria-hidden
          className="flex size-full items-center justify-center bg-[radial-gradient(color-mix(in_srgb,var(--color-casuro-dark)_9%,transparent)_1px,transparent_1px)] bg-[size:14px_14px]"
        >
          <span className="text-[2.5em] leading-none font-medium text-casuro-dark/25">
            {name.trim().charAt(0).toUpperCase() || "A"}
          </span>
        </div>
      )}
      {children}
    </div>
  );
}
