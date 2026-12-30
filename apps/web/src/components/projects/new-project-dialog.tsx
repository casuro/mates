"use client";

import { useState } from "react";
import { LockSimple, UsersThree } from "@phosphor-icons/react/ssr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BOARD_LIMITS, type BoardVisibility, type Project } from "@/lib/project-board";
import { said } from "./said";

// Make a project: its name, and whether
// the team sees it. The same dialog renames one, which keeps who
// sees it.

export type NewProjectInput = { name: string; visibility: BoardVisibility };

const AUDIENCES = [
  { value: "team", title: "Team", Icon: UsersThree },
  { value: "me", title: "Only me", Icon: LockSimple },
] as const;

export function NewProject({
  open,
  project,
  onClose,
  onCreate,
}: {
  open: boolean;
  /** The project to rename; left out, a new one is made. */
  project?: Project;
  onClose: () => void;
  onCreate: (input: NewProjectInput) => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  // The form unmounts with the dialog, so it opens empty every time.
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent className="gap-5 rounded-3xl p-6 sm:max-w-sm">
        <DialogHeader className="items-center text-center sm:text-center">
          <DialogTitle className="text-xl font-semibold tracking-tight">{project ? "Rename project" : "New project"}</DialogTitle>
          <DialogDescription className="sr-only">{project ? "Its name" : "Its name and who sees it"}</DialogDescription>
        </DialogHeader>
        <NewProjectForm project={project} saving={saving} onSaving={setSaving} onClose={onClose} onCreate={onCreate} />
      </DialogContent>
    </Dialog>
  );
}

function NewProjectForm({
  project,
  saving,
  onSaving,
  onClose,
  onCreate,
}: {
  project?: Project;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onClose: () => void;
  onCreate: (input: NewProjectInput) => Promise<unknown>;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [visibility, setVisibility] = useState<BoardVisibility>(project?.visibility ?? "team");
  const [error, setError] = useState<string | null>(null);
  const named = name.trim().length > 0;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!named || saving) return;
    onSaving(true);
    setError(null);
    try {
      await onCreate({ name: name.trim(), visibility });
      onClose();
    } catch (e) {
      setError(said(e, project ? "Could not rename the project" : "Could not create the project"));
    } finally {
      onSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4">
      <div>
        <Input
          aria-label="Name"
          aria-invalid={error !== null}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          placeholder="Name"
          maxLength={BOARD_LIMITS.PROJECT_NAME_MAX}
          autoComplete="off"
          autoFocus
          onFocus={(e) => project && e.currentTarget.select()}
          className="h-10 rounded-xl shadow-none focus-visible:border-casuro-dark/40 focus-visible:ring-0"
        />
        {error && (
          <p role="alert" className="mt-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>

      {!project && (
        <fieldset>
          <legend className="sr-only">Who sees it</legend>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-casuro-muted p-1">
            {AUDIENCES.map(({ value, title, Icon }) => (
              <label key={value} className="cursor-pointer">
                <input
                  type="radio"
                  name="project-visibility"
                  value={value}
                  checked={visibility === value}
                  onChange={() => setVisibility(value)}
                  className="peer sr-only"
                />
                <span className="flex h-8 items-center justify-center gap-1.5 rounded-lg text-sm font-medium text-muted-foreground transition-colors peer-checked:bg-background peer-checked:text-casuro-dark peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-casuro-dark/40 hover:text-casuro-dark">
                  <Icon aria-hidden className="size-4" />
                  {title}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid grid-cols-2 gap-3 pt-1">
        <Button type="button" variant="outline" disabled={saving} onClick={onClose} className="h-10 rounded-full text-sm shadow-none">
          Cancel
        </Button>
        <Button type="submit" variant="casuroDark" disabled={!named || saving} className="h-10 text-sm">
          {project ? (saving ? "Saving…" : "Save") : saving ? "Creating…" : "Create"}
        </Button>
      </div>
    </form>
  );
}
