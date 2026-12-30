"use client";

import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord } from "@/components/apps/types";
import type { Id } from "../../../../convex/_generated/dataModel";
import { asAppId } from "@/components/apps/use-app";
import { ArrowCounterClockwise, ImageSquare } from "@phosphor-icons/react/ssr";
import {
  PICTURE_BUTTON,
  ShelfPreview,
} from "@/components/apps/back/playbook/shelf-preview";
import {
  WhoPicker,
  type Visibility,
} from "@/components/apps/back/playbook/who-picker";
import {
  ReadmeSection,
  README_REQUEST,
} from "@/components/apps/back/playbook/readme-section";
import { sendAppBuilderMessage } from "@/components/apps/app-builder-chat";

// An app as a playbook (convex/microApps/playbooks.ts): a copy of its
// latest saved version in the library, for this workspace alone or for
// everyone, that others start their own app from. Saving again brings the
// playbook up to the app's latest version; apps already started from it
// are their owners' and do not change.
//
// Drawn as the card the library will show beside the words that make it,
// and, once it is on the shelf, a bar above them with its version and the
// way to take it off.

interface PlaybookState {
  fromPlaybook: boolean;
  canSave: boolean;
  headCommit: string | null;
  playbook: {
    title: string;
    about: string;
    visibility: Visibility;
    published: boolean;
    official: boolean;
    headCommit: string;
    uses: number;
    coverUrl: string | null;
    coverCustom: boolean;
  } | null;
  readme: string | null;
}

/** A picture its maker picked, uploaded and shown before it is saved. */
type PickedCover = { storageId: string; previewUrl: string };

const MAX_COVER_BYTES = 5 * 1024 * 1024;

export function PlaybookPanel({ app }: { app: AppRecord }) {
  const appId = asAppId(app._id);
  const state = useQuery(api.microApps.playbooks.forApp, { appId }) as
    PlaybookState | null | undefined;
  const save = useAction(api.microApps.playbooks.save);
  const unpublish = useMutation(api.microApps.playbooks.unpublish);
  const coverUploadUrl = useMutation(api.microApps.playbooks.coverUploadUrl);
  const existing = state?.playbook ?? null;
  const live = Boolean(existing?.published);

  // What is typed wins; until then, the playbook's own words, or the app's name.
  const [typedTitle, setTitle] = useState<string | null>(null);
  const [typedAbout, setAbout] = useState<string | null>(null);
  const [pickedWho, setPicked] = useState<Visibility | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  // The picture: one just picked, or back to the app's own, until saved.
  const [picked, setPickedCover] = useState<PickedCover | null>(null);
  const [appCover, setAppCover] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => (picked ? URL.revokeObjectURL(picked.previewUrl) : undefined),
    [picked],
  );
  const title = typedTitle ?? existing?.title ?? app.name;
  const about = typedAbout ?? existing?.about ?? "";
  const visibility: Visibility = pickedWho ?? existing?.visibility ?? "organization";

  const behind = Boolean(
    live &&
    existing &&
    state?.headCommit &&
    existing.headCommit !== state.headCommit,
  );
  const hasReadme = Boolean(state?.readme);
  const ready = Boolean(
    state?.canSave && hasReadme && title.trim() && about.trim(),
  );
  // The picture as it will be saved: the one picked, the app's, or the uploaded one kept.
  const customKept = Boolean(existing?.coverCustom && !appCover);
  const coverUrl =
    picked?.previewUrl ??
    (customKept ? (existing?.coverUrl ?? null) : (app.cover?.url ?? null));
  const coverChanged =
    Boolean(picked) || (appCover && Boolean(existing?.coverCustom));
  const coverArgs = picked
    ? { cover: picked.storageId as Id<"_storage"> }
    : appCover
      ? { appCover: true }
      : {};

  const pickCover = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast.error("Pick an image.");
    if (file.size > MAX_COVER_BYTES)
      return toast.error("That picture is too large (5 MB at most).");
    setUploading(true);
    try {
      const url = await coverUploadUrl({ appId });
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      const { storageId } = (await res.json()) as { storageId: string };
      setPickedCover({ storageId, previewUrl: URL.createObjectURL(file) });
      setAppCover(false);
    } catch (e) {
      toast.error(errorMessage(e, "The picture could not be uploaded."));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const askForReadme = async () => {
    if (!app.sessionId) return;
    try {
      await sendAppBuilderMessage(app.sessionId, README_REQUEST);
      toast.success("Asked the builder");
    } catch (e) {
      toast.error(errorMessage(e, "Could not ask the builder."));
    }
  };
  const afterSave = () => {
    setPickedCover(null);
    setAppCover(false);
  };

  const onSave = async () => {
    if (!ready || busy) return;
    setBusy("save");
    try {
      await save({
        appId,
        title: title.trim(),
        about: about.trim(),
        visibility,
        ...coverArgs,
      });
      afterSave();
      toast.success(
        live ? "The playbook is up to date." : "Saved to the library.",
      );
    } catch (e) {
      toast.error(errorMessage(e, "The playbook could not be saved."));
    } finally {
      setBusy(null);
    }
  };
  const onRemove = async () => {
    if (busy) return;
    setBusy("remove");
    try {
      await unpublish({ appId });
      toast.success("Taken out of the library.");
    } catch (e) {
      toast.error(errorMessage(e, "Could not take it out of the library."));
    } finally {
      setBusy(null);
    }
  };

  if (state === undefined)
    return (
      <p className="mx-auto w-full max-w-[880px] text-[13px] text-casuro-dark/55">
        Loading…
      </p>
    );
  if (state === null) return null;
  if (state.fromPlaybook) {
    return (
      <p className="mx-auto w-full max-w-[880px] py-16 text-center text-[13px] text-casuro-dark/55">
        This app was started from a playbook, so it cannot be saved as one.
      </p>
    );
  }

  // The words as they stand on the shelf, for a version update that changes nothing else.
  const onUpdateVersion = async () => {
    if (!existing || busy) return;
    setBusy("save");
    try {
      await save({
        appId,
        title: existing.title,
        about: existing.about,
        visibility: existing.visibility,
      });
      toast.success("The playbook is at the app's latest version.");
    } catch (e) {
      toast.error(errorMessage(e, "The playbook could not be updated."));
    } finally {
      setBusy(null);
    }
  };
  const wordsChanged =
    title.trim() !== existing?.title ||
    about.trim() !== existing?.about ||
    visibility !== existing?.visibility ||
    coverChanged;

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6">
      {/* As Publish draws the app: its picture, then a line of state, its
          name and what it is for (edited in place), then the actions. */}
      <form
        className="grid items-center gap-5 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)] sm:gap-7"
        onSubmit={(e) => {
          e.preventDefault();
          // Enter does what the button would: save the words, or bring a
          // playbook whose app has moved on up to its latest version.
          if (live && !wordsChanged) {
            if (behind) void onUpdateVersion();
            return;
          }
          void onSave();
        }}
      >
        <div className="min-w-0 space-y-2">
          <ShelfPreview
            coverUrl={coverUrl}
            title={title}
            busy={uploading}
            actions={
              <>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => void pickCover(e.target.files?.[0])}
                />
                <button
                  type="button"
                  className={PICTURE_BUTTON}
                  disabled={uploading}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImageSquare className="size-3.5" />
                  {uploading ? "Uploading…" : "Change"}
                </button>
                {(picked || customKept) && !uploading ? (
                  <button
                    type="button"
                    className={PICTURE_BUTTON}
                    onClick={() => {
                      setPickedCover(null);
                      setAppCover(Boolean(existing?.coverCustom));
                    }}
                  >
                    <ArrowCounterClockwise className="size-3.5" />
                    App&apos;s picture
                  </button>
                ) : null}
              </>
            }
          />
          {/* Where it stands, under its picture: on the shelf, how often
              it was started from, and the version it holds. */}
          {live && existing ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5 font-mono text-[11px] text-casuro-dark/75">
              <span className="text-casuro-green">
                In the library
              </span>
              <span>
                Used {existing.uses} {existing.uses === 1 ? "time" : "times"}
              </span>
              <span
                className="text-casuro-dark/75"
                title={behind ? "The app has saved newer versions" : undefined}
              >
                {existing.headCommit.slice(0, 7)}
                {behind && state.headCommit
                  ? ` → ${state.headCommit.slice(0, 7)}`
                  : ""}
              </span>
            </div>
          ) : null}
        </div>
        <div className="min-w-0 space-y-3">
          <div className="space-y-1.5">
            <Label
              htmlFor="playbook-title"
              className="font-mono text-[11px] leading-4 text-casuro-dark/75 font-normal"
            >
              Name
            </Label>
            <Input
              id="playbook-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Careers & hiring"
              maxLength={80}
              className="h-8 text-[13px] md:text-[13px]"
            />
          </div>
          <div className="space-y-1.5">
            <Label
              htmlFor="playbook-about"
              className="font-mono text-[11px] leading-4 text-casuro-dark/75 font-normal"
            >
              Description
            </Label>
            <Input
              id="playbook-about"
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              placeholder="One line on what it is for"
              maxLength={200}
              className="h-8 text-[13px] md:text-[13px]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="submit"
              variant="casuroYellow"
              size="sm"
              className="h-8 rounded-full px-4 text-[13px] font-medium"
              disabled={
                !ready || busy !== null || (live && !wordsChanged && !behind)
              }
              title={
                !state.canSave
                  ? "Nothing saved yet"
                  : !hasReadme
                    ? "Needs a README"
                    : undefined
              }
            >
              {busy === "save"
                ? "Saving…"
                : !live
                  ? "Save as playbook"
                  : wordsChanged || !behind
                    ? "Save changes"
                    : "Update version"}
            </Button>
            <WhoPicker
              value={visibility}
              onChange={setPicked}
            />
            {live ? (
              <Button
                type="button"
                variant="ghost"
                className="h-8 rounded-full border border-casuro-dark/10 px-3 text-[13px] hover:border-casuro-dark"
                disabled={busy !== null}
                onClick={() => void onRemove()}
              >
                {busy === "remove" ? "Taking off…" : "Take off the shelf"}
              </Button>
            ) : null}
          </div>
        </div>
      </form>

      <ReadmeSection
        readme={state.readme}
        canAsk={Boolean(app.sessionId)}
        onAsk={() => void askForReadme()}
      />
    </div>
  );
}
