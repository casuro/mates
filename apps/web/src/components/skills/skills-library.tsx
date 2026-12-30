"use client";

import { SettingsNote, SettingsReadOnly, SettingsSearch } from "@/components/settings/kit";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  Archive,
  Copy,
  DotsThree,
  DownloadSimple,
  Eye,
  PencilSimple,
  Plus,
  Sparkle,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  SKILL_TARGETS,
  skillFile,
  type SkillTarget,
} from "../../../convex/lib/skills";
import type { LibrarySkill } from "../../../convex/skills";
import { PRODUCT_NAME } from "@/lib/site";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { SkillEditorDialog, errorText, type SkillEditorTarget } from "./skill-editor-dialog";

// The organization's skills library, a section of Admin
// > General: Casuro's skills and the organization's own, each enabled or
// not and provisioned to the agents it serves. Owners and admins add,
// edit, enable and archive; everyone else reads.

type Filter = "all" | SkillTarget;

const TARGET_SHORT: Record<string, string> = { mate: "Mates" };

export function SkillsLibrary({ organizationId }: { organizationId: Id<"organizations"> | null }) {
  const view = useQuery(api.skills.library, organizationId ? { organizationId } : "skip");
  const setEnabled = useMutation(api.skills.setSkillEnabled);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<SkillEditorTarget | null>(null);
  const [archiving, setArchiving] = useState<{ skillId: Id<"skills">; title: string } | null>(null);

  const skills = useMemo(() => view?.skills ?? [], [view]);
  const canEdit = view?.canEdit ?? false;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter(
      (s) =>
        (filter === "all" || s.targets.includes(filter)) &&
        (!q || s.title.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)),
    );
  }, [skills, filter, search]);

  const toggle = async (s: LibrarySkill, enabled: boolean) => {
    if (!organizationId) return;
    try {
      await setEnabled({ organizationId, ref: s.ref, enabled });
    } catch (e) {
      toast.error(errorText(e, "Could not change the skill"));
    }
  };

  const open = (s: LibrarySkill, edit: boolean) =>
    setEditor(
      edit && s.kind === "custom"
        ? {
            mode: "edit",
            skillId: s.ref.slice("custom:".length) as Id<"skills">,
            title: s.title,
            description: s.description,
            instructions: s.instructions,
            targets: s.targets,
          }
        : { mode: "view", title: s.title, description: s.description, instructions: s.instructions, targets: s.targets },
    );

  const copy = async (s: LibrarySkill) => {
    try {
      await navigator.clipboard.writeText(skillFile(s));
      toast.success("SKILL.md copied");
    } catch {
      toast.error("Could not copy");
    }
  };

  const download = (s: LibrarySkill) => {
    const url = URL.createObjectURL(new Blob([skillFile(s)], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${s.name}.SKILL.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const counts: Record<string, number> = {
    all: skills.length,
    mate: skills.filter((s) => s.targets.includes("mate")).length,
  };

  return (
    <section>
      {/* The list's toolbar: who the skill is for on the left, search and
          the one action on the right. */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-casuro-muted p-0.5" role="tablist" aria-label="Agent">
          {(["all", ...SKILL_TARGETS] as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                "rounded-md px-2.5 py-1 text-[13px] transition-colors",
                filter === f
                  ? "bg-background font-medium text-casuro-dark shadow-sm"
                  : "text-casuro-dark/60 hover:text-casuro-dark",
              )}
            >
              {f === "all" ? "All" : TARGET_SHORT[f]} <span className="text-casuro-dark/40">{counts[f]}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
        {skills.length > 8 && (
          <SettingsSearch value={search} onChange={setSearch} label="Search skills" />
        )}
        {canEdit && organizationId && (
          <Button
            variant="casuroDark"
            size="sm"
            className="h-8 shrink-0 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium"
            onClick={() => setEditor({ mode: "create", organizationId })}
          >
            <Plus className="size-3.5" />
            New skill
          </Button>
        )}
        </div>
      </div>
      {view !== undefined && !canEdit && <SettingsReadOnly what="skills" />}

      {view === undefined ? (
        <div className="space-y-2">
          <Skeleton className="h-11 rounded-xl" />
          <Skeleton className="h-11 rounded-xl" />
        </div>
      ) : shown.length === 0 ? (
        <SettingsNote>No skills here yet.</SettingsNote>
      ) : (
        <ul className="divide-y divide-casuro-dark/8 overflow-hidden rounded-xl border border-casuro-dark/10 bg-background">
          {shown.map((s) => (
            <li key={s.ref} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => open(s, canEdit)}
                  className={cn(
                    "flex max-w-full items-center gap-1.5 text-left text-sm font-medium text-casuro-dark hover:underline",
                    !s.enabled && "text-casuro-dark/45",
                  )}
                >
                  <span className="truncate">{s.title}</span>
                  {s.kind === "builtin" && (
                    <Sparkle className="size-3 shrink-0 text-casuro-dark/40" weight="fill" aria-label={`${PRODUCT_NAME} skill`} />
                  )}
                </button>
                <p className={cn("truncate text-xs text-muted-foreground", !s.enabled && "opacity-60")}>
                  {s.description}
                </p>
              </div>
              <div className="hidden shrink-0 gap-1 sm:flex">
                {s.targets.map((t) => (
                  <span
                    key={t}
                    className="rounded-md bg-casuro-muted px-1.5 py-0.5 text-[12px] text-casuro-dark/70"
                  >
                    {TARGET_SHORT[t]}
                  </span>
                ))}
              </div>
              <Switch
                checked={s.enabled}
                onCheckedChange={(on) => void toggle(s, on)}
                disabled={!canEdit}
                aria-label={`${s.enabled ? "Disable" : "Enable"} ${s.title}`}
                className="shrink-0 data-[state=checked]:bg-casuro-dark data-[state=unchecked]:bg-casuro-dark/15"
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`${s.title} options`}
                    className="flex size-7 shrink-0 items-center justify-center rounded-full text-casuro-dark/60 transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
                  >
                    <DotsThree weight="bold" className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  {s.kind === "custom" && canEdit ? (
                    <DropdownMenuItem className="cursor-pointer gap-2" onSelect={() => open(s, true)}>
                      <PencilSimple className="size-4" />
                      Edit
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem className="cursor-pointer gap-2" onSelect={() => open(s, false)}>
                      <Eye className="size-4" />
                      View
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem className="cursor-pointer gap-2" onSelect={() => void copy(s)}>
                    <Copy className="size-4" />
                    Copy SKILL.md
                  </DropdownMenuItem>
                  <DropdownMenuItem className="cursor-pointer gap-2" onSelect={() => download(s)}>
                    <DownloadSimple className="size-4" />
                    Download
                  </DropdownMenuItem>
                  {s.kind === "custom" && canEdit && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="cursor-pointer gap-2 text-destructive focus:text-destructive"
                        onSelect={() =>
                          setArchiving({ skillId: s.ref.slice("custom:".length) as Id<"skills">, title: s.title })
                        }
                      >
                        <Archive className="size-4" />
                        Archive
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}

      {editor && <SkillEditorDialog target={editor} onClose={() => setEditor(null)} />}
      <ArchiveSkillDialog target={archiving} onClose={() => setArchiving(null)} />
    </section>
  );
}

function ArchiveSkillDialog({
  target,
  onClose,
}: {
  target: { skillId: Id<"skills">; title: string } | null;
  onClose: () => void;
}) {
  const archive = useMutation(api.skills.archiveSkill);
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Archive {target?.title}?</AlertDialogTitle>
          <AlertDialogDescription>
            It leaves the library, and every agent stops loading it from its next message.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className="bg-destructive text-white hover:bg-destructive/90"
            onClick={async () => {
              if (!target) return;
              setBusy(true);
              try {
                await archive({ skillId: target.skillId });
                onClose();
              } catch (e) {
                toast.error(errorText(e, "Could not archive the skill"));
              } finally {
                setBusy(false);
              }
            }}
          >
            Archive
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
