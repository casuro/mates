"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Globe } from "@phosphor-icons/react/ssr";
import { api } from "../../../../../convex/_generated/api";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { BLOCK } from "@/components/brand/corners";

// The head of the view: the app's name, edited where it is read, and the
// address under it. The address is fixed at creation, so it is only shown.

export function NameAndAddress({ app, address }: { app: AppRecord; address: string | null }) {
  const appId = asAppId(app._id);
  const rename = useMutation(api.microApps.apps.rename);
  const [name, setName] = useState(app.name);
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim();
  const dirty = Boolean(trimmed) && trimmed !== app.name;

  const saveName = async () => {
    if (!trimmed || trimmed === app.name) return;
    setSaving(true);
    try {
      await rename({ appId, name: trimmed });
      toast.success("Renamed");
    } catch (e) {
      toast.error(errorMessage(e, "Could not rename."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <header className="space-y-1">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void saveName();
        }}
        className="flex items-center gap-2"
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            // Escape puts the saved name back.
            if (e.key === "Escape") setName(app.name);
          }}
          aria-label="App name"
          maxLength={80}
          spellCheck={false}
          className={cn(BLOCK, "-ml-2 h-10 min-w-0 flex-1 bg-transparent px-2 font-display text-[24px] font-medium tracking-[-0.01em] text-casuro-dark outline-hidden transition-colors placeholder:text-casuro-dark/30 hover:bg-casuro-muted focus-visible:bg-casuro-muted")}
          placeholder="Name this app"
        />
        {(dirty || saving) && (
          <button
            type="submit"
            disabled={saving || !dirty}
            className="h-8 shrink-0 cursor-pointer rounded-full bg-casuro-dark px-3.5 text-[13px] font-medium text-casuro-dark-foreground transition-opacity disabled:cursor-default disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        )}
      </form>
      <p className="flex items-center gap-1.5 font-mono text-[11px] text-casuro-dark/75" title={address ?? app.slug}>
        <Globe className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{address ? address.replace(/^https:\/\//, "") : app.slug}</span>
      </p>
    </header>
  );
}
