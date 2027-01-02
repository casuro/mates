"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { DEFAULT_MATE_MODEL, EXECUTIVE_ASSISTANT } from "../../../convex/mates/defaults";
import { randomMascotCharacter } from "../../../convex/lib/agentLooks";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import {
  THINKING_OPTIONS,
  providerLogo,
  type ThinkingOption,
} from "@/components/panel/agent-visuals";
import { ProviderLogo, opticalSize, providerName } from "@/components/ai/provider-logo";
import AIModelSelector, { type EffortLevel } from "@/components/kokonutui/ai-model-selector";
import { OFFERS_ROUTER } from "../../../convex/lib/ai/editionModels";
import { CASURO_AUTO } from "../../../convex/lib/ai/routing";
import { Brain, Cube, Info, Lightning, SlidersHorizontal } from "@phosphor-icons/react/ssr";
import type { OwnAvatar } from "@/lib/own-avatar";
import { unkept, wearable } from "./avatar-draft";
import { AvatarMaker } from "./avatar-maker";
import { AvatarUpload } from "./avatar-upload";
import { MascotLookPicker } from "@/components/ui/mascot-look-picker";
import { MateSharing } from "./mate-sharing";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AutoHeight } from "@/components/ui/auto-height";

// Create or edit a mate: its face (a look, or an avatar of its own from
// ./avatar-maker or ./avatar-upload, which takes the window over meanwhile), name, brief, and whether it
// runs on Auto-mate or on one model at one reasoning level. The brief is
// the whole personality; everything else is a default the owner can leave
// alone.
//
// The models on offer are the organization's, not a list kept here: what
// an admin enabled under Settings > Models (convex/mates/index.ts
// modelOptions), the router first. Enabling a model there is what makes
// it appear here.

const EFFORTS: EffortLevel[] = THINKING_OPTIONS.map((t) => ({ id: t.id, label: t.label }));

// The example is the Executive Assistant everyone already has, so the
// dialog shows what a mate's brief looks like in the mate's own words.
const EXAMPLE_BRIEF = EXECUTIVE_ASSISTANT.instructions;

/** A mate as the queries hand it out: its row, and its own avatar's pictures. */
type EditedMate = Doc<"mates"> & { avatar?: OwnAvatar | null };

export function MateDialog({
  open,
  onOpenChange,
  organizationId,
  mate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: Id<"organizations">;
  /** Editing an existing mate; absent = creating one. */
  mate?: EditedMate;
}) {
  // The window is making an avatar: closing it goes back to the mate, with
  // what was typed still there.
  const [making, setMaking] = useState(false);
  const change = (next: boolean) => {
    if (!next && making) setMaking(false);
    else onOpenChange(next);
  };
  // The content unmounts with the dialog, so the form starts from the mate
  // as it is now every time it opens.
  return (
    <Dialog open={open} onOpenChange={change}>
      {open && (
        <MateForm
          organizationId={organizationId}
          mate={mate}
          onOpenChange={onOpenChange}
          making={making}
          onMaking={setMaking}
        />
      )}
    </Dialog>
  );
}

function MateForm({
  organizationId,
  mate,
  onOpenChange,
  making,
  onMaking,
}: {
  organizationId: Id<"organizations">;
  mate?: EditedMate;
  onOpenChange: (open: boolean) => void;
  making: boolean;
  onMaking: (making: boolean) => void;
}) {
  const router = useRouter();
  const create = useMutation(api.mates.index.create);
  const update = useMutation(api.mates.index.update);
  const remove = useMutation(api.mates.index.remove);

  const [name, setName] = useState(mate?.name ?? "");
  const [instructions, setInstructions] = useState(mate?.instructions ?? "");
  // Auto-mate: the mate picks the best enabled model for each turn, so
  // there is no model or reasoning to choose. On by default for a new
  // mate; an existing one shows whatever it was saved with.
  const [auto, setAuto] = useState(mate ? (mate.model ?? "").startsWith("casuro/") : OFFERS_ROUTER);
  // Empty until the owner picks: the default depends on what the org
  // allows, which arrives with the options.
  const [picked, setPicked] = useState(mate?.model && !mate.model.startsWith("casuro/") ? mate.model : "");
  const options = useQuery(api.mates.index.modelOptions, {
    organizationId,
    ...(mate?.model ? { current: mate.model } : {}),
  });
  // The router is the toggle, not a row in the picker.
  const pickable = useMemo(
    () =>
      (options ?? [])
        .filter((o) => !o.id.startsWith("casuro/"))
        .map((o) => ({
          id: o.id,
          name: o.label,
          maker: providerName(o.provider),
          older: o.older,
          efforts: EFFORTS,
          icon: <ProviderLogo provider={o.provider} size={opticalSize(o.provider, 14)} className="shrink-0" />,
        })),
    [options],
  );
  const chosen =
    picked ||
    (pickable.some((o) => o.id === DEFAULT_MATE_MODEL) ? DEFAULT_MATE_MODEL : (pickable[0]?.id ?? ""));
  const model = auto ? CASURO_AUTO : chosen;
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingOption>(
    (mate?.thinkingLevel as ThinkingOption | undefined) ?? "low",
  );
  // A new mate starts as a random animal; a saved one shows what it is
  // drawn as (convex/lib/agentLooks shapeOf).
  const [shape, setShape] = useState<string>(() => mate?.shape ?? randomMascotCharacter());
  // Its own avatar, worn instead of the look above; null when it has none.
  const [avatarId, setAvatarId] = useState<Id<"mateAvatars"> | null>(mate?.avatarId ?? null);
  const madeHere = avatarId !== null && avatarId !== mate?.avatarId;
  const fresh = useQuery(api.mates.avatars.get, madeHere ? { avatarId } : "skip");
  const avatar = madeHere ? wearable(fresh) : avatarId ? (mate?.avatar ?? null) : null;
  const { keep, begun } = useMadeAvatars(making, avatarId);
  const [uploads, setUploads] = useState(false);
  const Making = uploads ? AvatarUpload : AvatarMaker;
  // Off unless chosen: the chat shows the mate's answers, not its working.
  const [showReasoning, setShowReasoning] = useState(mate?.showReasoning ?? false);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [tab, setTab] = useState<"profile" | "visibility">("profile");

  const selector = pickable.length > 0 && (
    <AIModelSelector
      models={pickable}
      value={{ model: chosen, effort: thinkingLevel }}
      onChange={(next) => {
        if (next.model !== chosen) setPicked(next.model);
        const level = THINKING_OPTIONS.find((t) => t.id === next.effort)?.id;
        if (level) setThinkingLevel(level);
      }}
    />
  );

  const canSave = name.trim().length > 0 && instructions.trim().length > 0 && !!model && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      if (mate) {
        await update({
          mateId: mate._id,
          name: name.trim(),
          instructions: instructions.trim(),
          model,
          thinkingLevel,
          shape,
          ...(avatarId !== (mate.avatarId ?? null) ? { avatarId } : {}),
          showReasoning,
        });
        keep(avatarId);
        toast.success("Mate updated");
        onOpenChange(false);
      } else {
        const mateId = await create({
          organizationId,
          name: name.trim(),
          instructions: instructions.trim(),
          model,
          thinkingLevel,
          shape,
          ...(avatarId ? { avatarId } : {}),
          ...(showReasoning ? { showReasoning } : {}),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          locale: navigator.language,
          acceptLanguage: navigator.languages.join(","),
        });
        keep(avatarId);
        onOpenChange(false);
        router.push(`/mates/${mateId}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!mate) return;
    setSaving(true);
    try {
      await remove({ mateId: mate._id });
      setConfirmingDelete(false);
      onOpenChange(false);
      router.push("/");
      toast.success(`${mate.name} was deleted`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not delete");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogContent
        className="rounded-3xl sm:max-w-lg"
        onInteractOutside={(e) => (saving || making) && e.preventDefault()}
        onEscapeKeyDown={(e) => saving && e.preventDefault()}
      >
          {/* An existing mate opens on its tabs: its profile, and its
              visibility (./mate-sharing), which saves as it changes. */}
          {making ? (
            <DialogHeader>
              <DialogTitle>Avatar</DialogTitle>
            </DialogHeader>
          ) : mate ? (
            <DialogHeader>
              <DialogTitle className="sr-only">{mate.name}&apos;s settings</DialogTitle>
              <Tabs value={tab} onValueChange={(t) => setTab(t as "profile" | "visibility")}>
                <TabsList className="h-9 rounded-full bg-casuro-muted">
                  <TabsTrigger value="profile" className="px-4">
                    Profile
                  </TabsTrigger>
                  <TabsTrigger value="visibility" className="px-4">
                    Visibility
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </DialogHeader>
          ) : (
            <DialogHeader>
              <DialogTitle>Create a mate</DialogTitle>
              <DialogDescription>
                Give it a name and tell it what it is for. It gets its own computer with a browser, and you can watch it work.
              </DialogDescription>
            </DialogHeader>
          )}

          {/* Switching tabs grows or shrinks the dialog smoothly. */}
          <AutoHeight className="grid gap-4">
          {making ? (
            <Making
              organizationId={organizationId}
              onMade={begun}
              onUse={(id) => {
                setAvatarId(id);
                onMaking(false);
              }}
            />
          ) : mate && tab === "visibility" ? (
            <div className="-mx-6 max-h-[60dvh] overflow-y-auto px-6 pb-1">
              <MateSharing mate={mate} />
            </div>
          ) : (
          <>
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <MascotLookPicker
                shape={shape}
                label={name || "Mate"}
                size={48}
                avatar={avatar}
                onGenerate={() => {
                  setUploads(false);
                  onMaking(true);
                }}
                onUpload={() => {
                  setUploads(true);
                  onMaking(true);
                }}
                onBuiltIn={() => setAvatarId(null)}
                onChange={setShape}
              />
              <div className="flex-1">
                <Label htmlFor="mate-name" className="sr-only">
                  Name
                </Label>
                <Input
                  id="mate-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Name, e.g. Melon"
                  autoFocus={!mate}
                  className="h-11 rounded-xl text-base"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mate-brief">What it does</Label>
              <Textarea
                id="mate-brief"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder={EXAMPLE_BRIEF}
                rows={5}
                className="rounded-xl text-sm leading-relaxed"
              />
              {!mate && !instructions && (
                <button
                  type="button"
                  onClick={() => setInstructions(EXAMPLE_BRIEF)}
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  Use the example
                </button>
              )}
            </div>

            {OFFERS_ROUTER ? (
              <div className="rounded-2xl border border-casuro-dark/10 px-4 py-3">
                <div className="flex items-center gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={providerLogo("casuro")} alt="" className="h-5 w-5 shrink-0" />
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Label htmlFor="mate-auto" className="text-sm font-medium text-casuro-dark">
                      Auto-mate
                    </Label>
                    <HoverCard openDelay={150} closeDelay={80}>
                      <HoverCardTrigger asChild>
                        <button
                          type="button"
                          aria-label="What Auto-mate does"
                          className="flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-casuro-dark focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        >
                          <Info className="h-4 w-4" />
                        </button>
                      </HoverCardTrigger>
                      <HoverCardContent align="start" className="w-60 rounded-2xl p-3 text-xs text-casuro-dark">
                        <p className="mb-2 text-[11px] font-medium text-muted-foreground">
                          A model picked for each turn
                        </p>
                        <ul className="space-y-1.5">
                          <li className="flex items-center gap-2">
                            <Lightning weight="duotone" className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                            Quick asks: fast and cheap
                          </li>
                          <li className="flex items-center gap-2">
                            <Brain weight="duotone" className="h-3.5 w-3.5 shrink-0 text-violet-500" />
                            Careful work: the strongest
                          </li>
                          <li className="flex items-center gap-2">
                            <SlidersHorizontal weight="duotone" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            Off: pin a model and reasoning
                          </li>
                        </ul>
                      </HoverCardContent>
                    </HoverCard>
                  </div>
                  <Switch id="mate-auto" checked={auto} onCheckedChange={setAuto} disabled={saving} />
                </div>
                {!auto && (
                  <div className="mt-3 flex h-8 items-center border-t border-casuro-dark/8 box-content pt-3">
                    {selector}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-3 rounded-2xl border border-casuro-dark/10 py-2 pr-2 pl-4">
                <Cube weight="duotone" className="h-5 w-5 shrink-0 text-sky-500" />
                <span className="min-w-0 flex-1 text-sm font-medium text-casuro-dark">Model</span>
                <div className="flex h-8 min-w-0 items-center">{selector}</div>
              </div>
            )}

            {/* Drawn like the row above it. */}
            <div className="flex items-center gap-3 rounded-2xl border border-casuro-dark/10 px-4 py-3">
              <Brain weight="duotone" className="h-5 w-5 shrink-0 text-violet-500" />
              <Label htmlFor="mate-reasoning" className="min-w-0 flex-1 text-sm font-medium text-casuro-dark">
                Show reasoning
              </Label>
              <Switch
                id="mate-reasoning"
                checked={showReasoning}
                onCheckedChange={setShowReasoning}
                disabled={saving}
              />
            </div>
          </div>

          <DialogFooter className="mt-2 sm:justify-between">
            {mate ? (
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setConfirmingDelete(true)}
                className="rounded-full text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                Delete mate
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              disabled={!canSave}
              onClick={() => void save()}
              className="rounded-full bg-casuro-dark px-5 text-casuro-dark-foreground hover:bg-casuro-dark/90"
            >
              {saving ? "Saving…" : mate ? "Save" : "Create"}
            </Button>
          </DialogFooter>
          </>
          )}
          </AutoHeight>
      </DialogContent>

      <AlertDialog open={confirmingDelete} onOpenChange={(o) => !saving && setConfirmingDelete(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {mate?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The conversation and its routines go with it. Your computer, its files, and its logins
              stay for your other mates.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * The avatars made while the window is open, dropped once nothing keeps
 * them: when the making closes, all but the one the form wears (even one the
 * server was only then beginning); when the window closes, all but the one
 * that was saved.
 */
function useMadeAvatars(making: boolean, worn: Id<"mateAvatars"> | null) {
  const drop = useMutation(api.mates.avatars.drop);
  const made = useRef(new Set<Id<"mateAvatars">>());
  const saved = useRef<Id<"mateAvatars"> | null>(null);
  // What to spare now; undefined while one is being made, when nothing goes.
  const spare = useRef<Id<"mateAvatars"> | null | undefined>(undefined);

  const sweep = useCallback(() => {
    if (spare.current === undefined) return;
    for (const id of unkept(made.current, spare.current)) {
      made.current.delete(id);
      // One this misses is swept by the server.
      void drop({ avatarId: id }).catch(() => {});
    }
  }, [drop]);

  useEffect(() => {
    spare.current = making ? undefined : worn;
    sweep();
  }, [making, worn, sweep]);

  useEffect(
    () => () => {
      spare.current = saved.current;
      sweep();
    },
    [sweep],
  );

  const begun = useCallback(
    (id: Id<"mateAvatars">) => {
      made.current.add(id);
      sweep();
    },
    [sweep],
  );
  const keep = useCallback((id: Id<"mateAvatars"> | null) => {
    saved.current = id;
  }, []);
  return { begun, keep };
}
