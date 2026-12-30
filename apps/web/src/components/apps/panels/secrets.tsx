"use client";

import { useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Plus } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord, AppSecret, AppSpace } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import {
  addDraft,
  draftProblems,
  draftSaves,
  pasteIntoDraft,
  saveSummary,
  settleDrafts,
  type SecretDraft,
} from "@/components/apps/secret-drafts";
import {
  DRAFT_FORM,
  DraftForm,
  DraftRow,
  draftNameId,
  EditCell,
  EmptyCell,
  GridCard,
  GridHead,
  GridRow,
  PlatformCell,
  RotateButton,
  SetCell,
  SPACES,
  type Route,
} from "@/components/apps/back/secrets/secret-grid";
import { cn } from "@/lib/utils";
import { SLAB, SLAB_ROW } from "@/components/brand/corners";
import { PRODUCT_NAME, PRODUCT_NAMES } from "@/lib/site";

// An app's secrets:
// names, and a saved value only when the eye asks for it. The live and preview
// sets are separate; the builder's sandbox only ever holds preview ones.
// They are drawn as one grid, a key per row and a column per space, so a
// key set in one space and missing in the other shows at once, and they
// are edited in the grid: a value is typed in its own cell, a new key in a
// new row. The ones the
// app's code reads (its casuro.json) come first, "Not set" until the owner
// gives each space a value. Changing a live one restarts the app; a preview
// one reaches the running preview at once. A key the app now sends to
// another host than it was given for is held until the owner allows that. The platform's sit below, not
// the owner's to change, folded but for the platform token.
//
// Each space has its own platform token, so a token seen in
// the builder's sandbox reaches only preview. Rotating one mints a new token
// and the old one stops working at once: the live app is redeployed with the
// new one, and a running preview reads it again at once.

/** The platform token, the one platform value the owner can act on (rotate). */
const TOKEN = "CASURO_APP_TOKEN";

export function SecretsPanel({ app }: { app: AppRecord }) {
  const appId = asAppId(app._id);
  const secrets = useQuery(api.microApps.secrets.listSecrets, { appId }) as AppSecret[] | undefined;
  const liveLocked = useQuery(api.microApps.secrets.liveKeysLocked, { appId }) ?? false;
  const setSecret = useMutation(api.microApps.secrets.setSecret);
  const allowSecret = useMutation(api.microApps.secrets.allowSecret);
  const deleteSecret = useMutation(api.microApps.secrets.deleteSecret);
  const revealSecret = useAction(api.microApps.secrets.revealSecret);
  const reveal = async (space: AppSpace, name: string) => {
    try {
      return await revealSecret({ appId, space, name });
    } catch (e) {
      toast.error(errorMessage(e, "Could not show it."));
      return null;
    }
  };
  // Everything is edited in the table itself: one cell at a time for a key
  // that has a row, and a new row for each new key, as many as the owner
  // adds, saved together. Null when none is open.
  const [editing, setEditing] = useState<{ space: AppSpace; name: string } | null>(null);
  const [drafts, setDrafts] = useState<SecretDraft[] | null>(null);
  // Problems are shown once Save has been tried, not while a name is typed.
  const [tried, setTried] = useState(false);
  // The draft whose name takes the focus when it appears: the one just added.
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const nextDraft = useRef(0);
  const newDraftId = () => String(++nextDraft.current);
  const [showPlatform, setShowPlatform] = useState(false);
  const needed = app.neededSecrets ?? [];
  const purpose = (name: string) => needed.find((n) => n.name === name)?.description || null;
  const hostOf = (name: string) => needed.find((n) => n.name === name)?.host ?? null;
  // Where a key goes, for its cell. Preview: only to the declared host, or
  // held by the preview itself (where the builder can read it). Live:
  // locked to the declared host when Casuro's key proxy is set up;
  // otherwise the published app holds the key itself.
  const route = (space: AppSpace, name: string): Route => {
    const host = hostOf(name);
    if (space === "preview") {
      return host
        ? { short: `Only to ${host}`, full: `Sent only to ${host}`, locked: true }
        : {
            short: "The preview holds it",
            full: "Not locked: the preview holds this key itself, and its builder can read it. Use a test value here",
            locked: false,
          };
    }
    if (host && liveLocked) {
      return { short: `Locked to ${host}`, full: `Locked: only usable for ${host}, the app never holds it`, locked: true };
    }
    return host
      ? null
      : {
          short: "The app holds it",
          full: "Not locked: the app holds this key itself, because it does not say which service it is for",
          locked: false,
        };
  };
  const [deleting, setDeleting] = useState<{ space: AppSpace; name: string } | null>(null);
  const rotateToken = useMutation(api.microApps.apps.rotateToken);
  const [rotating, setRotating] = useState<AppSpace | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (space: AppSpace, name: string, value: string) => {
    setBusy(true);
    try {
      await setSecret({ appId, space, name, value, sentTo: hostOf(name) });
      toast.success(`${name} saved`);
      setEditing(null);
    } catch (e) {
      toast.error(errorMessage(e, "Could not save it."));
    } finally {
      setBusy(false);
    }
  };

  const allow = async (name: string) => {
    setBusy(true);
    try {
      await allowSecret({ appId, name, host: hostOf(name) });
      toast.success(`${name} allowed`);
    } catch (e) {
      toast.error(errorMessage(e, "Could not allow it."));
    } finally {
      setBusy(false);
    }
  };

  const addRow = () => {
    const id = newDraftId();
    setEditing(null);
    setFocusDraft(id);
    setDrafts((current) => addDraft(current, id));
  };

  const closeDrafts = () => {
    setDrafts(null);
    setTried(false);
  };

  // Every new key at once. Nothing is sent until every row is right; then
  // each space of each row is its own save, as it is from a cell. What
  // failed stays in the table, so nothing typed is lost, and the toast says
  // what was saved and what was not.
  const saveNew = async () => {
    if (!drafts || busy) return;
    setTried(true);
    const problems = draftProblems(drafts, keys);
    const bad = problems.findIndex(Boolean);
    if (bad >= 0) {
      document.getElementById(draftNameId(drafts[bad].id))?.focus();
      return;
    }
    setBusy(true);
    const outcomes: { id: string; space: AppSpace; ok: boolean }[] = [];
    let firstError: unknown = null;
    for (const one of draftSaves(drafts)) {
      try {
        await setSecret({ appId, space: one.space, name: one.name, value: one.value, sentTo: hostOf(one.name) });
        outcomes.push({ id: one.id, space: one.space, ok: true });
      } catch (e) {
        firstError ??= e;
        outcomes.push({ id: one.id, space: one.space, ok: false });
      }
    }
    const { left, saved, failed } = settleDrafts(drafts, outcomes);
    if (left.length === 0) {
      toast.success(saveSummary(saved, failed));
      closeDrafts();
    } else {
      toast.error(`${saveSummary(saved, failed)} ${errorMessage(firstError, "")}`.trim());
      setDrafts(left);
      setTried(false);
    }
    setBusy(false);
  };

  const startEdit = (space: AppSpace, name: string) => {
    setEditing({ space, name });
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteSecret({ appId, space: deleting.space, name: deleting.name });
      toast.success(`${deleting.name} deleted`);
      setDeleting(null);
    } catch (e) {
      toast.error(errorMessage(e, "Could not delete it."));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    if (!rotating) return;
    setBusy(true);
    try {
      await rotateToken({ appId, space: rotating });
      toast.success(rotating === "live" ? "Live token replaced. The app is restarting." : "Preview token replaced.");
      setRotating(null);
    } catch (e) {
      toast.error(errorMessage(e, "Could not replace the token."));
    } finally {
      setBusy(false);
    }
  };

  const all = secrets ?? [];
  const owned = all.filter((s) => s.source === "owner");
  const platform = all.filter((s) => s.source === "platform");
  const ownerValue = (space: AppSpace, name: string) => owned.find((s) => s.space === space && s.name === name);
  // Every key the app reads, then every key the owner has set in either
  // space: what the app reads first, in casuro.json's order; then by name.
  const order = (name: string) => {
    const at = needed.findIndex((n) => n.name === name);
    return at < 0 ? needed.length : at;
  };
  const keys = [...new Set([...needed.map((n) => n.name), ...owned.map((s) => s.name)])].sort(
    (a, b) => order(a) - order(b) || a.localeCompare(b),
  );
  // What is wrong with each new row, against the keys already listed.
  const problems = drafts ? draftProblems(drafts, keys) : null;
  const isNeeded = (name: string) => needed.some((n) => n.name === name);
  const notSet = SPACES.reduce(
    (count, { space }) => count + needed.filter((n) => !ownerValue(space, n.name)).length,
    0,
  );
  const platformNames = [...new Set(platform.map((p) => p.name))].filter((n) => n !== TOKEN).sort((a, b) => a.localeCompare(b));
  const platformIn = (space: AppSpace, name: string) => platform.some((p) => p.space === space && p.name === name);

  return (
    <div className="@container mx-auto w-full max-w-[880px] space-y-8">
      <section className="space-y-3">
        <div className="flex min-h-8 items-center justify-between gap-3 px-0.5">
          <span className="font-mono text-[11px] text-casuro-dark/75">
            {secrets !== undefined && notSet > 0 ? `${notSet} not set` : ""}
          </span>
          <div className="flex items-center gap-1.5">
            {/* The new rows' Cancel and Save fade in to the left of Add
                secret, which keeps its place and its look, so nothing jumps
                or flips colour when rows open; each press adds one more. */}
            {drafts && (
              <div className="flex animate-in items-center gap-1.5 duration-200 fade-in-0 slide-in-from-right-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="h-8 rounded-full px-3 text-[13px] text-casuro-dark/65 hover:bg-casuro-muted"
                  disabled={busy}
                  onClick={closeDrafts}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form={DRAFT_FORM}
                  variant="casuroDark"
                  className="h-8 rounded-full px-3.5 text-[13px]"
                  disabled={busy}
                >
                  {busy ? "Saving…" : "Save"}
                </Button>
              </div>
            )}
            <Button
              type="button"
              variant="ghost"
              className="h-8 gap-1.5 rounded-full bg-casuro-muted px-3.5 text-[13px] text-casuro-dark transition-colors hover:bg-casuro-dark/10"
              disabled={secrets === undefined || busy}
              onClick={addRow}
            >
              <Plus className="size-3.5" weight="regular" />
              Add secret
            </Button>
          </div>
        </div>
        {secrets === undefined ? (
          <Skeleton className={cn(SLAB, "h-28 w-full")} />
        ) : (
          // One table: the keys the owner sets, then the ones Casuro sets,
          // which are not theirs to change but for rotating the token.
          <GridCard>
            <GridHead first="Key" />
            {drafts && (
              <DraftForm onSave={() => void saveNew()} onCancel={closeDrafts}>
                {drafts.map((draft, i) => (
                  <DraftRow
                    key={draft.id}
                    draft={draft}
                    problem={tried ? (problems?.[i] ?? null) : null}
                    autoFocus={draft.id === focusDraft}
                    onChange={(next) => setDrafts((current) => current?.map((d) => (d.id === next.id ? next : d)) ?? null)}
                    onPaste={(entries) =>
                      setDrafts((current) => (current ? pasteIntoDraft(current, draft.id, entries, newDraftId) : null))
                    }
                    onRemove={() => {
                      const left = drafts.filter((d) => d.id !== draft.id);
                      if (left.length === 0) closeDrafts();
                      else setDrafts(left);
                    }}
                    onSave={() => void saveNew()}
                    onCancel={closeDrafts}
                  />
                ))}
              </DraftForm>
            )}
            {keys.map((name) => (
              <GridRow
                key={name}
                name={name}
                purpose={purpose(name)}
                cells={{
                  preview: keyCell("preview", name),
                  live: keyCell("live", name),
                }}
              />
            ))}
            <GridRow
              name={TOKEN}
              cells={{
                preview: (
                  <PlatformCell
                    present={platformIn("preview", TOKEN)}
                    action={<RotateButton onClick={() => setRotating("preview")} />}
                  />
                ),
                live: (
                  <PlatformCell
                    present={platformIn("live", TOKEN)}
                    action={<RotateButton onClick={() => setRotating("live")} />}
                  />
                ),
              }}
            />
            {showPlatform &&
              platformNames.map((name) => (
                <GridRow
                  key={name}
                  name={name}
                  cells={{
                    preview: <PlatformCell present={platformIn("preview", name)} />,
                    live: <PlatformCell present={platformIn("live", name)} />,
                  }}
                />
              ))}
            {platformNames.length > 0 && (
              <button
                type="button"
                onClick={() => setShowPlatform((v) => !v)}
                className={cn(SLAB_ROW, "w-full cursor-pointer px-3 py-2 text-left font-mono text-[11px] text-casuro-dark/75 transition-colors hover:bg-background/60 hover:text-casuro-dark")}
              >
                {showPlatform ? `Hide ${PRODUCT_NAMES} own` : `${platformNames.length} more set by ${PRODUCT_NAME}`}
              </button>
            )}
          </GridCard>
        )}
      </section>

      <AlertDialog open={rotating !== null} onOpenChange={(open) => !open && !busy && setRotating(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate the {rotating === "live" ? "live" : "preview"} token?</AlertDialogTitle>
            <AlertDialogDescription>
              {rotating === "live"
                ? "The app's platform token (CASURO_APP_TOKEN) is replaced and the old one stops working at once. The published app restarts with the new one, which takes a moment."
                : "The preview's platform token (CASURO_APP_TOKEN) is replaced and the old one stops working at once. The preview picks up the new one right away."}{" "}
              Do this if you think the token has been seen by someone it should not have.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void rotate();
              }}
            >
              {busy ? "Rotating…" : "Rotate token"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && !busy && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              Delete {deleting?.name}
              {deleting ? ` (${deleting.space === "live" ? "live" : "preview"})` : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The app no longer gets this value{deleting?.space === "live" ? " and restarts" : ""}. Anything that
              needs it stops working.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );

  /** One key's value in one space: being typed, set (Replace, Delete) or not (Add). */
  function keyCell(space: AppSpace, name: string) {
    if (editing?.space === space && editing.name === name) {
      return (
        <EditCell
          label={`${name}, ${space} value`}
          busy={busy}
          onSave={(value) => void save(space, name, value)}
          onCancel={() => setEditing(null)}
        />
      );
    }
    const value = ownerValue(space, name);
    if (value) {
      return (
        <SetCell
          secret={value}
          route={route(space, name)}
          held={value.held ? { host: hostOf(name), busy, onAllow: () => void allow(name) } : null}
          onReveal={() => reveal(space, name)}
          onReplace={() => startEdit(space, name)}
          onDelete={() => setDeleting({ space, name })}
        />
      );
    }
    return (
      <EmptyCell
        name={name}
        needed={isNeeded(name)}
        route={route(space, name)}
        onAdd={() => startEdit(space, name)}
      />
    );
  }
}
