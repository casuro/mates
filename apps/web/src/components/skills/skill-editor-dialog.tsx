"use client";

import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Copy, FileMd, UploadSimple } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  MAX_SKILL_DESCRIPTION,
  MAX_SKILL_INSTRUCTIONS,
  MAX_SKILL_TITLE,
  SKILL_TARGETS,
  SKILL_TARGET_LABELS,
  parseSkillFile,
  skillFile,
  skillSlug,
  type SkillTarget,
} from "../../../convex/lib/skills";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  MarkdownEditor,
  setMarkdown,
  useMarkdownEditor,
} from "./markdown-editor";

// One skill, written, edited or read. A skill is a
// SKILL.md: its front matter (name, when to use it, who it is for) sits
// beside the document as fields, and the instructions are edited as rich
// text that saves as markdown. The SKILL.md tab shows the file an agent
// reads, editable as text; Import reads one in. Casuro's skills open
// read-only.

export type SkillEditorTarget =
  | {
      mode: "create";
      organizationId: Id<"organizations">;
      targets?: SkillTarget[];
    }
  | {
      mode: "edit";
      skillId: Id<"skills">;
      title: string;
      description: string;
      instructions: string;
      targets: SkillTarget[];
    }
  | {
      mode: "view";
      title: string;
      description: string;
      instructions: string;
      targets: SkillTarget[];
    };

export function errorText(e: unknown, fallback: string): string {
  return e instanceof Error
    ? e.message.replace(/^.*Error: /, "").replace(/\s+at [\s\S]*$/, "")
    : fallback;
}

export function SkillEditorDialog({
  target,
  onClose,
  onCreated,
}: {
  target: SkillEditorTarget;
  onClose: () => void;
  /** After a create, with the new skill's reference and who it is for. */
  onCreated?: (ref: string, targets: SkillTarget[]) => void | Promise<void>;
}) {
  const create = useMutation(api.skills.createSkill);
  const update = useMutation(api.skills.updateSkill);
  const readOnly = target.mode === "view";
  const creating = target.mode === "create";

  const [title, setTitle] = useState(creating ? "" : target.title);
  const [description, setDescription] = useState(
    creating ? "" : target.description,
  );
  const [targets, setTargets] = useState<SkillTarget[]>(
    target.mode === "create"
      ? (target.targets ?? ["mate"])
      : target.targets,
  );
  const [instructions, setInstructions] = useState(
    creating ? "" : target.instructions,
  );
  const [view, setView] = useState<"document" | "file">("document");
  const [source, setSource] = useState("");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const editor = useMarkdownEditor({
    markdown: instructions,
    editable: !readOnly,
    placeholder: "Write what the agent should know and do.",
    onChange: setInstructions,
  });

  const draft = { title, description, instructions, targets };
  const slug = skillSlug(title);
  const ready =
    title.trim() &&
    description.trim() &&
    instructions.trim() &&
    targets.length > 0;

  // Fields and document from a SKILL.md, as import and the file tab do.
  const apply = (text: string): boolean => {
    try {
      const file = parseSkillFile(text);
      if (file.title) setTitle(file.title.slice(0, MAX_SKILL_TITLE));
      if (file.description)
        setDescription(file.description.slice(0, MAX_SKILL_DESCRIPTION));
      if (file.targets) setTargets(file.targets);
      setInstructions(file.instructions);
      setMarkdown(editor, file.instructions);
      setSourceError(null);
      return true;
    } catch (e) {
      setSourceError(errorText(e, "This file could not be read"));
      return false;
    }
  };

  const showFile = () => {
    setSource(skillFile(draft));
    setSourceError(null);
    setView("file");
  };
  const showDocument = () => {
    if (readOnly || apply(source)) setView("document");
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    if (view === "file") setSource(text);
    if (apply(text)) toast.success(`Read ${file.name}`);
    else setView("file");
  };

  const copyFile = async () => {
    try {
      await navigator.clipboard.writeText(
        view === "file" ? source : skillFile(draft),
      );
      toast.success("SKILL.md copied");
    } catch {
      toast.error("Could not copy");
    }
  };

  const submit = async () => {
    if (readOnly) return;
    // From the file tab, the file is the truth (state set by apply lands
    // after this render, so it is read again here).
    let body = draft;
    if (view === "file") {
      if (!apply(source)) return;
      const file = parseSkillFile(source);
      body = {
        title: file.title || title,
        description: file.description || description,
        instructions: file.instructions,
        targets: file.targets ?? targets,
      };
    }
    setSaving(true);
    try {
      if (target.mode === "create") {
        const ref = await create({
          organizationId: target.organizationId,
          ...body,
        });
        await onCreated?.(ref, body.targets);
        toast.success(`${body.title.trim()} added to the library`);
      } else if (target.mode === "edit") {
        await update({ skillId: target.skillId, ...body });
        toast.success("Skill saved");
      }
      onClose();
    } catch (e) {
      toast.error(errorText(e, "Could not save the skill"));
    } finally {
      setSaving(false);
    }
  };

  const toggleTarget = (t: SkillTarget, on: boolean) =>
    setTargets((now) =>
      SKILL_TARGETS.filter((x) => (x === t ? on : now.includes(x))),
    );

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="flex h-[90dvh] max-h-[880px] flex-col gap-0 overflow-hidden rounded-3xl p-0 sm:max-w-5xl">
        {/* Header */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-casuro-dark/10 py-3 pr-14 pl-6">
          <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
            <DialogTitle className="truncate text-base">
              {creating ? "New skill" : readOnly ? title : "Edit skill"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {readOnly
                ? "A skill, read-only."
                : "A skill, saved as a SKILL.md."}
            </DialogDescription>
          </div>
          <div
            className="flex rounded-full bg-casuro-muted p-0.5"
            role="tablist"
            aria-label="View"
          >
            {(
              [
                ["document", "Document", showDocument],
                ["file", "SKILL.md", showFile],
              ] as const
            ).map(([id, label, go]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={view === id}
                onClick={() => view !== id && go()}
                className={cn(
                  "rounded-full px-3 py-1 text-xs transition-colors",
                  view === id
                    ? "bg-background font-medium text-casuro-dark shadow-sm"
                    : "text-casuro-dark/60 hover:text-casuro-dark",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {!readOnly && (
              <>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".md,.markdown,text/markdown,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    void importFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 rounded-full text-xs"
                  onClick={() => fileInput.current?.click()}
                >
                  <UploadSimple className="size-3.5" />
                  Import
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1.5 rounded-full text-xs"
              onClick={() => void copyFile()}
            >
              <Copy className="size-3.5" />
              Copy
            </Button>
          </div>
        </div>

        {/* Body: the document, and its front matter beside it */}
        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] overflow-y-auto lg:grid-cols-[minmax(0,1fr)_300px] lg:grid-rows-1 lg:overflow-hidden">
          <aside className="order-1 border-b border-casuro-dark/10 bg-casuro-muted/40 p-5 lg:order-2 lg:overflow-y-auto lg:border-b-0 lg:border-l">
            <p className="mb-4 flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-casuro-dark/50 uppercase">
              <FileMd className="size-3.5" />
              Front matter
            </p>
            <div className="space-y-5">
              <Field
                label="Name"
                hint={
                  slug ? (
                    <>
                      Agents know it as{" "}
                      <code className="text-[11px]">{slug}</code>
                    </>
                  ) : undefined
                }
              >
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={MAX_SKILL_TITLE}
                  placeholder="Our support tone"
                  disabled={readOnly || view === "file"}
                  className="h-9 bg-background text-sm"
                />
              </Field>
              <Field
                label="When to use it"
                hint={
                  description.length > MAX_SKILL_DESCRIPTION * 0.8
                    ? `${description.length} / ${MAX_SKILL_DESCRIPTION}`
                    : undefined
                }
              >
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={MAX_SKILL_DESCRIPTION}
                  rows={4}
                  placeholder="How our support team writes to customers. Use when writing any customer message."
                  disabled={readOnly || view === "file"}
                  className="resize-none bg-background text-sm"
                />
              </Field>
              <fieldset>
                <legend className="mb-2 text-xs font-medium text-casuro-dark">
                  Available to
                </legend>
                <div className="space-y-2">
                  {SKILL_TARGETS.map((t) => (
                    <label
                      key={t}
                      className={cn(
                        "flex items-center gap-2.5 rounded-xl border bg-background px-3 py-2 transition-colors",
                        targets.includes(t)
                          ? "border-casuro-dark/30"
                          : "border-casuro-dark/10",
                        !(readOnly || view === "file") &&
                          "cursor-pointer hover:border-casuro-dark/30",
                      )}
                    >
                      <Checkbox
                        checked={targets.includes(t)}
                        onCheckedChange={(c) => toggleTarget(t, c === true)}
                        disabled={readOnly || view === "file"}
                      />
                      <span className="text-sm text-casuro-dark">
                        {SKILL_TARGET_LABELS[t]}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          </aside>

          <section
            className="order-2 flex min-h-[55dvh] flex-col lg:order-1 lg:min-h-0"
            aria-label="Instructions"
          >
            {view === "document" ? (
              <MarkdownEditor editor={editor} className="h-full" />
            ) : (
              <div className="flex h-full min-h-0 flex-col">
                {sourceError && (
                  <p
                    role="alert"
                    className="border-b border-destructive/20 bg-destructive/5 px-6 py-2 text-xs text-destructive"
                  >
                    {sourceError}
                  </p>
                )}
                <textarea
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value);
                    setSourceError(null);
                  }}
                  readOnly={readOnly}
                  spellCheck={false}
                  aria-label="SKILL.md"
                  className="min-h-0 flex-1 resize-none bg-background px-6 py-5 font-mono text-xs leading-5 text-casuro-dark outline-none"
                />
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 border-t border-casuro-dark/10 px-6 py-3">
          {instructions.length > MAX_SKILL_INSTRUCTIONS * 0.8 && (
            <p className="mr-auto text-xs text-muted-foreground">
              {instructions.length.toLocaleString("en-US")} /{" "}
              {MAX_SKILL_INSTRUCTIONS.toLocaleString("en-US")}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 rounded-full text-xs"
            onClick={onClose}
            disabled={saving}
          >
            {readOnly ? "Close" : "Cancel"}
          </Button>
          {!readOnly && (
            <Button
              type="button"
              variant="casuroDark"
              size="sm"
              className="h-9 rounded-full px-5 text-xs"
              disabled={saving || (view === "document" && !ready)}
              onClick={() => void submit()}
            >
              {saving ? "Saving…" : creating ? "Add to library" : "Save"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-casuro-dark">{label}</span>
      {children}
      {hint && (
        <span className="text-[11px] text-muted-foreground">{hint}</span>
      )}
    </label>
  );
}
