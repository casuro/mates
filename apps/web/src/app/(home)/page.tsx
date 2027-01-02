"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAction, useQuery } from "convex/react";
import { toast } from "sonner";
import { formatDistanceToNowStrict } from "date-fns";
import { Plus } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { pluginById } from "../../../convex/lib/matePlugins";
import { ProtectedPage } from "@/components/access-guard";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { NotificationBell } from "@/components/ui/notification-bell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAccount } from "@/components/account-provider";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { MateDialog } from "@/components/mates/mate-dialog";
import { MatePlaybooks } from "@/components/mates/mate-playbooks";
import { PluginBrowser } from "@/components/mates/plugin-browser";
import { readAskImage, setPendingAsk } from "@/lib/mate-pending-ask";
import { cn } from "@/lib/utils";
import { HAIRLINE, SECTION_LABEL } from "@/components/brand/page-type";
import { HomeGreeting } from "./home-greeting";
import { MatePrompt } from "./mate-prompt";
import { CARD } from "@/components/brand/corners";

// Home (/): the prompt, then your three most recent mates as cards, or,
// with no mate yet, three to take off the shelf. Each card opens the mate's page (chat
// beside its screen).

/** How many mates the page shows; every mate is in the sidebar. */
const RECENT_MATES = 3;

function glimpse(text: string, max = 140): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max).trimEnd() + "…" : t;
}

function MatesPage() {
  const router = useRouter();
  const { accountId: orgId } = useAccount();
  const route = useAction(api.mates.quickStart.route);
  const mates = useQuery(
    api.mates.index.list,
    orgId ? { organizationId: orgId as Id<"organizations">, withLocked: true } : "skip"
  );
  const [creating, setCreating] = useState(false);
  const [browsing, setBrowsing] = useState(false);

  // A plugin sign-in ends back here (api/mates/plugins/[pluginId]/callback)
  // with how it went in the query string: said once, then cleared.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const plugin = pluginById(params.get("plugin") ?? "");
    if (!plugin) return;
    if (params.has("error")) toast.error(`${plugin.name} sign-in failed: ${params.get("error")}`);
    else if (params.has("connected")) toast.success(`${plugin.name} signed in`);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // Whatever was typed goes to the mate that already does this, or to a new
  // one; either way it arrives as the conversation's first message.
  // Text reaches the mate's chat in the address; an ask with images waits
  // in memory for the chat to take (lib/mate-pending-ask.ts).
  const open = async (mateId: Id<"mates">, prompt: string, files: File[]) => {
    if (files.length === 0) {
      router.push(`/mates/${mateId}?ask=${encodeURIComponent(prompt)}`);
      return;
    }
    setPendingAsk({ mateId, text: prompt, images: await Promise.all(files.map(readAskImage)) });
    router.push(`/mates/${mateId}`);
  };

  const ask = async (prompt: string, pickedMateId: Id<"mates"> | null, files: File[]) => {
    if (!orgId) return;
    // A mate picked on the box gets the ask as it is.
    if (pickedMateId) {
      await open(pickedMateId, prompt, files);
      return;
    }
    try {
      const { mateId, created } = await route({
        organizationId: orgId as Id<"organizations">,
        prompt,
      });
      if (created) toast.success("Made a mate for this");
      await open(mateId, prompt, files);
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not start"
      );
      // The box keeps what was typed when the ask fails.
      throw e;
    }
  };

  return (
    <div className="flex min-h-[100dvh] min-w-0 flex-col animate-in fade-in duration-300">
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 bg-background pr-6">
        <div className="flex items-center gap-2 px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <NotificationBell />
        </div>
      </header>

      {/* The prompt and what follows it sit in the middle of the page; the
          bottom padding is the header's height, so the middle is the
          window's, not the space under the header's. */}
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 pt-6 pb-18">
        <HomeGreeting organizationId={(orgId as Id<"organizations"> | null) ?? null} />
        <MatePrompt mates={mates ?? []} onSubmit={ask} disabled={!orgId} />

        {mates === undefined && (
          <div className="mx-auto grid w-full max-w-2xl gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className={cn(CARD, "h-[164px]")} />
            ))}
          </div>
        )}

        {mates && mates.length === 0 && orgId && (
          // No mate yet: three off the shelf (components/mates/mate-playbooks),
          // as wide as the prompt above them, and the way to make one's own.
          <div className="mx-auto w-full max-w-2xl">
            <div className="mb-3 pl-1">
              <h2 className={SECTION_LABEL}>Start with a mate</h2>
              <p className="mt-0.5 text-[13px] leading-relaxed text-casuro-dark/60">
                A mate is an assistant with its own computer. Take one of these as it is, and change it whenever you like.
              </p>
            </div>
            <MatePlaybooks organizationId={orgId as Id<"organizations">} />
            <div className="mt-4 flex items-center justify-center gap-4 text-sm">
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="cursor-pointer text-casuro-dark underline-offset-4 hover:underline"
              >
                Create your own
              </button>
              <button
                type="button"
                onClick={() => setBrowsing(true)}
                className="cursor-pointer text-muted-foreground underline-offset-4 hover:text-casuro-dark hover:underline"
              >
                Browse plugins
              </button>
            </div>
          </div>
        )}

        {mates && mates.length > 0 && (
          // As wide as the prompt above it: the three mates used most
          // recently, the rest being in the sidebar.
          <div className="mx-auto w-full max-w-2xl">
            <div className="mb-3 flex items-center justify-between pl-1">
              <h2 className={SECTION_LABEL}>Recent mates</h2>
              <div className="flex items-center gap-1.5">
                <Button
                  onClick={() => setBrowsing(true)}
                  variant="outline"
                  className="h-8 cursor-pointer rounded-full px-3.5 text-[13px] shadow-none"
                >
                  Plugins
                </Button>
                <Button
                  onClick={() => setCreating(true)}
                  variant="outline"
                  size="icon"
                  aria-label="New mate"
                  title="New mate"
                  className="size-8 cursor-pointer rounded-full shadow-none"
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {mates.slice(0, RECENT_MATES).map((mate) => (
                // A muted card (the face is cut out, not
                // blended, so it does not flash as the fill changes on hover): the mate's face and its
                // name in the display face, then a ruled mono row at its foot.
                <Link
                  key={mate._id}
                  href={`/mates/${mate._id}`}
                  className={cn(CARD, "group flex min-h-[164px] min-w-0 flex-col bg-casuro-muted p-4 transition-colors hover:bg-casuro-muted-strong")}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={30} frozen={false} cutOut />
                    <h3 className="truncate font-display text-[17px] leading-[1.2] font-medium tracking-[-0.01em] text-casuro-dark">
                      {mate.name}
                    </h3>
                  </div>
                  <p className="mt-2.5 mb-4 line-clamp-2 text-[13px] leading-relaxed text-casuro-dark/60">
                    {glimpse(mate.instructions, 90)}
                  </p>
                  <dl className={cn("mt-auto flex items-baseline justify-between gap-2 border-t pt-2.5", HAIRLINE, SECTION_LABEL)}>
                    <dt className="text-casuro-dark/50">Last active</dt>
                    <dd className="truncate">
                      {mate.lastMessageAt ? formatDistanceToNowStrict(mate.lastMessageAt, { addSuffix: true }) : "Not yet"}
                    </dd>
                  </dl>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>

      {orgId && (
        <>
          <PluginBrowser
            organizationId={orgId as Id<"organizations">}
            mates={mates?.filter((mate) => !mate.locked) ?? []}
            open={browsing}
            onOpenChange={setBrowsing}
          />
          <MateDialog
            open={creating}
            onOpenChange={setCreating}
            organizationId={orgId as Id<"organizations">}
          />
        </>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <ProtectedPage>
      <MatesPage />
    </ProtectedPage>
  );
}
