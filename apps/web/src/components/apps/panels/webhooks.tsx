"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, Copy } from "@phosphor-icons/react/ssr";
import { appHost, appsDomain } from "@/components/apps/logic";
import type { AppSpace } from "@/components/apps/types";
import { cn } from "@/lib/utils";
import { SLAB, SLAB_ROW } from "@/components/brand/corners";

// The routes an outside service may call with no sign-in (the app's
// casuro.json "webhooks"), as the addresses to give it: the published
// app's are its live version's, the preview's the latest saved version's,
// as the platform reports the gateway opens them (microApps.apps.get).

export type OpenWebhooks = Record<AppSpace, string[]>;

const SPACES: { space: AppSpace; label: string }[] = [
  { space: "live", label: "Live" },
  { space: "preview", label: "Preview" },
];

/** Whether either space opens any route, so the tab is shown at all. */
export function hasWebhooks(open: OpenWebhooks | null | undefined): boolean {
  return Boolean(open && (open.live.length > 0 || open.preview.length > 0));
}

export function WebhooksPanel({ slug, open }: { slug: string; open: OpenWebhooks }) {
  const domain = appsDomain();
  return (
    <div className="space-y-5">
      {SPACES.filter(({ space }) => open[space].length > 0).map(({ space, label }) => (
        <section key={space}>
          <h3 className="mb-2 px-1 font-mono text-[11px] leading-4 text-casuro-dark/75">{label}</h3>
          <ul className={cn(SLAB, "bg-casuro-muted px-2 py-1 text-[13px]")}>
            {open[space].map((path) => (
              <AddressRow key={path} address={domain ? `https://${appHost(slug, domain, space)}${path}` : path} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function AddressRow({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy the address");
    }
  };
  return (
    <li className={cn(SLAB_ROW, "flex items-center gap-2 px-3 py-2 transition-colors hover:bg-background/60")}>
      <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-casuro-dark" title={address}>
        {address}
      </span>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy address"}
        className={cn(
          "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-casuro-dark/25",
          copied ? "text-casuro-green" : "text-casuro-dark/55 hover:bg-background hover:text-casuro-dark",
        )}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </li>
  );
}
