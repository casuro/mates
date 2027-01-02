"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ArrowRight, Plus } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useAccount } from "@/components/account-provider";
import AIComposer, { type ComposerTarget } from "@/components/kokonutui/ai-composer";
import { MateAvatar, mateInk } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NotificationBell } from "@/components/ui/notification-bell";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ANY_BUILDER, AppSuggestions } from "@/components/apps/apps-home-parts";
import { PAGE_TITLE, SECTION_LABEL } from "@/components/brand/page-type";
import { cn } from "@/lib/utils";
import { AppCover } from "@/components/apps/app-cover";
import { PlaybookCard, type Playbook } from "@/components/apps/playbook-card";
import { PlaybooksModal } from "@/components/apps/playbooks-modal";
import { appAddress, appsDomain, errorMessage, recentApps, suggestAppName } from "@/components/apps/logic";
import type { AppSummary } from "@/components/apps/types";
import { PANEL } from "@/components/brand/corners";

// The Apps home: one block in the middle of the window with what the page is for and a box
// to say what to build; under it the workspace's apps, each as a card with
// its cover.
// Describing an app creates it at once, named from the
// description, and opens its builder with the description as the first
// message; "Start with a name" is the one way to choose the name first.
// Only the workspace's admins and owners may create one;
// the box stays for everyone and the dialog says so, rather than vanishing
// without a word.

export default function AppsPage() {
  const { accountId } = useAccount();
  const apps = useQuery(api.microApps.apps.list, accountId ? { organizationId: accountId } : "skip") as
    | AppSummary[]
    | undefined;
  // The page shows the few apps last worked on; every app is in the
  // sidebar's panel beside it (components/library/library-sidebar-panel.tsx).
  const recent = useMemo(() => recentApps(apps ?? [], RECENT_APPS), [apps]);
  const [naming, setNaming] = useState(false);
  // undefined while loading; the create mutation is the judge either way.
  const canCreate = useQuery(api.core.auth.queries.isOrgAdmin, accountId ? { organizationId: accountId } : "skip");
  const router = useRouter();
  const create = useMutation(api.microApps.apps.create);

  // A description creates the app at once, named from it, and opens its
  // builder with the description as the first message. The name can be
  // changed later in Settings; the address made from it stays.
  // Whose hands build it: one of the person's own mates, picked on the box,
  // or Casuro's builder when none is.
  const mates = useQuery(api.mates.index.list, accountId ? { organizationId: accountId } : "skip");
  const targets = useMemo<ComposerTarget[]>(
    () =>
      (mates ?? []).map((mate) => ({
        id: mate._id,
        label: mate.name,
        hint: mateAbout(mate.instructions) || `${mate.name} builds this app`,
        color: mateInk(mate.color),
        icon: <MateAvatar name={mate.name} shape={mate.shape} avatar={avatarOf(mate)} size={16} />,
      })),
    [mates],
  );

  // The mate picked on the box, for a start that does not go through it
  // (a playbook).
  const [pickedMate, setPickedMate] = useState<string | null>(null);

  // The shelf: finished apps to start from (convex/microApps/playbooks.ts).
  const playbooks = useQuery(api.microApps.playbooks.list, accountId ? { organizationId: accountId } : "skip") as
    | Playbook[]
    | undefined;
  const startHere = useMemo(() => (playbooks ?? []).slice(0, PLAYBOOKS_SHOWN), [playbooks]);
  const [shownPlaybook, setShownPlaybook] = useState<Playbook | null>(null);

  const buildFrom = async (prompt: string, mateId?: string) => {
    if (!accountId) return;
    if (canCreate === false) {
      toast.error(NOT_ADMIN);
      return;
    }
    try {
      const { appId } = (await create({
        organizationId: accountId,
        name: suggestAppName(prompt) || "New app",
        prompt,
        ...(mateId ? { mateId: mateId as Id<"mates"> } : {}),
      })) as { appId: string };
      router.push(`/apps/${appId}`);
    } catch (e) {
      toast.error(errorMessage(e, "The app could not be created."));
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

      {/* One block in the middle of the window, as on Home and Evaluations:
          the bottom padding is the header's height, so the middle is the
          window's. */}
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 pt-6 pb-18">
        <h1 className={cn("mb-6", PAGE_TITLE)}>What should we build?</h1>

        <div id="tour-apps" className="mx-auto flex w-full max-w-2xl flex-col">
          <AIComposer
            tall
            placeholder="An app where ..."
            activity="Opening the builder"
            targets={targets}
            anyTarget={ANY_BUILDER}
            targetsLabel="Mates"
            iconsInMenuOnly
            onTargetChange={setPickedMate}
            onSubmit={({ text, target }) => buildFrom(text.trim(), target?.id)}
            disabled={!accountId}
            className="mx-auto mb-8 max-w-2xl"
          />

          <h2 className={cn("mb-3 pl-1", SECTION_LABEL)}>
            {apps !== undefined && apps.length === 0 ? (startHere.length > 0 ? "Playbooks" : "Suggested for you") : "Recent apps"}
          </h2>
          {apps === undefined ? (
            <div className={GRID}>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className={cn(PANEL, "aspect-[1200/630] w-full")} />
              ))}
            </div>
          ) : apps.length === 0 && startHere.length > 0 ? (
            // Nothing made yet: finished apps to start from. Picking one
            // shows it first (the library's window); it is not made by a click.
            <div className={GRID}>
              {startHere.map((playbook) => (
                <PlaybookCard key={playbook._id} playbook={playbook} starting={false} disabled={false} onUse={() => setShownPlaybook(playbook)} />
              ))}
            </div>
          ) : apps.length === 0 ? (
            <AppSuggestions onPick={(prompt) => void buildFrom(prompt)} />
          ) : (
            <div className={GRID}>
              {recent.map((app) => (
                <AppCard key={app._id} app={app} />
              ))}
            </div>
          )}

          {/* A bare start: a name, and the builder asks what it is for. */}
          <div className="mx-auto mt-6">
            <button
              type="button"
              onClick={() => setNaming(true)}
              disabled={!accountId}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] text-casuro-dark/60 outline-hidden transition-colors hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/15 disabled:pointer-events-none disabled:opacity-50"
            >
              <Plus className="size-3.5" />
              Start with a name
            </button>
          </div>
        </div>
      </div>

      <PlaybooksModal
        open={shownPlaybook !== null}
        onOpenChange={(open) => !open && setShownPlaybook(null)}
        first={shownPlaybook}
        mateId={pickedMate}
      />

      {accountId && naming && (
        <NewAppDialog organizationId={accountId} notAdmin={canCreate === false} onClose={() => setNaming(false)} />
      )}
    </div>
  );
}

// Cards two across, one on a phone: wide enough that a cover can be read.
/** What a mate is for, in the few words the picker has room for. */
function mateAbout(instructions: string): string {
  const text = instructions.replace(/\s+/g, " ").trim();
  return text.length > 110 ? `${text.slice(0, 110).trimEnd()}…` : text;
}

/** How many apps the page shows under the message box: one row. */
const RECENT_APPS = 3;
const GRID = "grid grid-cols-3 gap-3";

// An app's state on its card: one plain word.
const STATUS_WORD: Record<AppSummary["status"], string> = { draft: "Draft", live: "Live", paused: "Paused", deleted: "Deleted" };

// One app is its cover and nothing else, so a page of apps is a page of
// pictures. When it is pointed at or reached with the keyboard the whole
// picture goes behind frosted glass, and its name, address, version and
// state show on the glass with an arrow at the bottom right; the whole card
// opens its builder. On a screen that cannot hover, they are always shown.
function AppCard({ app }: { app: AppSummary }) {
  const address = appAddress(app.slug, appsDomain());
  return (
    <Link
      href={`/apps/${app._id}`}
      aria-label={`${app.name}, ${app.status}`}
      className={cn(PANEL, "group block outline-hidden focus-visible:ring-2 focus-visible:ring-casuro-dark/25")}
    >
      <AppCover
        url={app.coverUrl}
        name={app.name}
        className={cn(PANEL, "text-[16px]")}
      >
        {/* The whole picture goes behind frosted glass, and the app's
            details sit on the glass. */}
        <div className="absolute inset-0 flex items-end gap-2 rounded-[inherit] bg-background/55 p-2.5 opacity-0 backdrop-blur-md backdrop-saturate-150 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
          <div className="min-w-0 flex-1">
            {/* The state leads, in plain words; the name is the largest thing
                on the card; where it lives is the small print. */}
            <span className="block font-mono text-[11px] leading-4 text-casuro-dark/75">{STATUS_WORD[app.status]}</span>
            <div className="truncate font-display text-[17px] leading-5 font-medium tracking-[-0.01em] text-casuro-dark">{app.name}</div>
            <div className="truncate font-mono text-[11px] leading-4 text-casuro-dark/60">
              {app.liveReleaseNumber ? `Version ${app.liveReleaseNumber} · ` : ""}
              {address ? address.replace(/^https:\/\//, "") : app.slug}
            </div>
          </div>
          <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-casuro-dark text-casuro-dark-foreground">
            <ArrowRight className="size-3.5" weight="bold" />
          </span>
        </div>
      </AppCover>
    </Link>
  );
}

/** How many playbooks an account with no apps is shown: one row. The library has them all. */
const PLAYBOOKS_SHOWN = 3;

const NOT_ADMIN =
  "Only this workspace's admins can create apps. Ask an admin to create it, or to make you an admin.";

function NewAppDialog({
  organizationId,
  notAdmin,
  onClose,
}: {
  organizationId: Id<"organizations">;
  notAdmin: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const create = useMutation(api.microApps.apps.create);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const trimmed = name.trim();
  const shown = notAdmin ? NOT_ADMIN : problem;

  const submit = async () => {
    if (!trimmed || busy || notAdmin) return;
    setBusy(true);
    setProblem(null);
    try {
      const { appId } = (await create({
        organizationId,
        name: trimmed,
      })) as { appId: string };
      onClose();
      router.push(`/apps/${appId}`);
    } catch (e) {
      // Shown in the dialog, as the platform said it: the most likely refusal
      // is that the person is not an admin, and that needs reading, not a toast.
      setProblem(errorMessage(e, "The app could not be created."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New app</DialogTitle>
          <DialogDescription>
            The name becomes its address, which stays. You can change the name itself later.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="space-y-4"
        >
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Team lunch orders"
            aria-label="App name"
            maxLength={80}
            disabled={notAdmin}
          />
          {shown && (
            <p role="alert" className="text-[13px] text-red-700 dark:text-red-300">
              {shown}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="casuroDark" disabled={!trimmed || busy || notAdmin}>
              {busy ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
