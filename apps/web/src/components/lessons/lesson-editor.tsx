"use client";

import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Extension } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { Check, DotsThree, LinkBreak, ListBullets, ListNumbers, Play, ShareNetwork, TextB, TextH, Trash } from "@phosphor-icons/react/ssr";
import { errorMessage } from "@/components/apps/logic";
import { LINE } from "@/components/brand/corners";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { startInMates } from "@/lib/lesson-links";
import { stepsRefusal } from "@/lib/lesson-steps";
import { cn } from "@/lib/utils";
import { DOCUMENT, keepsAll } from "./kept";
import { copyComing, isChanged, saved, tidy, type LessonText, type Writing } from "./writing";

// One lesson as a document, as the Mac app shows it: a title, a description
// and numbered steps, with what is said about a step under it. What is kept
// is Markdown (apps/desktop/electron/lessons.cjs reads it), and it is written
// as such when it has more than the document can show (kept.ts).

const TITLE_MAX = 120, DESCRIPTION_MAX = 300; // convex/lessons/lessons.ts
// The sizes of an app's bar, its breadcrumb and the chat; taller to the finger on a phone.
const BUTTON = "h-9 gap-1.5 rounded-full px-3 text-[13px] has-[>svg]:px-3 md:h-7 md:px-2.5 md:text-[12px] md:has-[>svg]:px-2.5";
/** A press on a button leaves the cursor where the person writes. */
const stay = (e: MouseEvent) => e.preventDefault();
const MENU_ITEM = "h-7 cursor-pointer gap-2.5 rounded-md px-2 text-[13px]";

export function LessonEditor({
  lessonKey,
  writing,
  onChange,
  onSave,
  onShare,
  onStopSharing,
  onRemove,
}: {
  /** Null while it was never saved. */
  lessonKey: string | null;
  writing: Writing;
  /** Told how it changes: a save may end while more is written. */
  onChange: (change: (writing: Writing) => Writing) => void;
  /** Gives when it was saved. */
  onSave: (text: LessonText) => Promise<number>;
  /** Saves it too, and gives its link: null when the words went to another lesson, which is not shared. */
  onShare?: (text: LessonText) => Promise<{ link: string | null; updatedAt: number }>;
  /** Only for one that is shared. */
  onStopSharing?: () => Promise<void>;
  onRemove?: () => Promise<void>;
}) {
  const { now, turn } = writing;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState<"stop" | "remove" | null>(null);
  const changed = isChanged(writing);
  const refusal = useMemo(() => (now.body.trim() ? stepsRefusal(now.body) : null), [now.body]);
  const ready = !!now.title.trim() && !!now.body.trim() && !refusal;
  const wrong = error || refusal;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e, "That did not work. Try again."));
    }
    setBusy(false);
  };
  const set = (patch: Partial<LessonText>) => {
    setError("");
    onChange((was) => ({ ...was, now: { ...was.now, ...patch } }));
  };
  const save = () =>
    run(async () => {
      if (!ready || !changed) return;
      const updatedAt = await onSave(now);
      onChange((was) => saved(was, now, updatedAt));
    });
  const share = () =>
    run(async () => {
      const made = onShare!(now);
      const copying = copyComing(made.then(({ link }) => link ?? Promise.reject(new Error("There is no link."))));
      copying.catch(() => {}); // said below, once it is saved
      const { link, updatedAt } = await made;
      onChange((was) => saved(was, now, updatedAt));
      if (!link) return;
      await copying;
      setCopied(true);
    });

  return (
    <form
      aria-label={lessonKey ? "Lesson" : "New lesson"}
      className="group flex h-[100dvh] min-w-0 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "s" || !(e.metaKey || e.ctrlKey)) return;
        e.preventDefault();
        void save();
      }}
    >
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-1.5 px-4">
        <div className="flex h-12 items-center">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mx-2 hidden data-[orientation=vertical]:h-4 sm:block" />
        </div>
        <div className="order-last -ml-1.5 flex h-10 w-full items-center group-has-[textarea]:hidden sm:order-none sm:ml-0 sm:w-auto">{editor && <Tools editor={editor} />}</div>
        <div className="ml-auto flex h-12 items-center gap-1.5">
          {onShare && (
            <Button type="button" variant="ghost" onMouseDown={stay} disabled={busy || !ready} onClick={() => void share()} className={BUTTON}>
              {copied ? <Check className="size-3.5" /> : <ShareNetwork className="size-3.5" />}
              <span aria-live="polite">{copied ? "Link copied" : "Share"}</span>
            </Button>
          )}
          {onRemove && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" aria-label="More" title="More" className="size-9 rounded-full p-0 md:size-7">
                  <DotsThree weight="bold" className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={6} className="w-40 min-w-0 rounded-xl p-1">
                {onStopSharing && (
                  <DropdownMenuItem onSelect={() => setAsked("stop")} className={cn(MENU_ITEM, "text-casuro-dark")}>
                    <LinkBreak className="size-4 text-casuro-dark" />
                    Stop sharing
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => setAsked("remove")} className={cn(MENU_ITEM, "text-destructive focus:text-destructive")}>
                  <Trash className="size-4 text-destructive" />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {changed || !lessonKey ? (
            <Button type="submit" variant="casuroDark" onMouseDown={stay} disabled={busy || !ready || !changed} className={BUTTON}>
              Save
            </Button>
          ) : (
            <Button asChild variant="casuroDark" className={BUTTON}>
              <a href={startInMates(lessonKey)}>
                <Play weight="fill" className="size-3" />
                Start in Mates
              </a>
            </Button>
          )}
        </div>
      </header>
      {wrong && (
        <p role="alert" className="shrink-0 px-4 pb-2 text-[13px] leading-5 break-words text-destructive sm:text-right">
          {wrong}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[640px] flex-col px-5 pt-3 pb-10 sm:px-6">
          <Line label="Title" value={now.title} max={TITLE_MAX} autoFocus={!lessonKey && !now.title} onChange={(title) => set({ title })} className="text-base leading-6 font-medium md:text-sm md:leading-5" />
          <Line label="Description" value={now.description} max={DESCRIPTION_MAX} onChange={(description) => set({ description })} onEnter={() => (editor ? editor.commands.focus("start") : document.querySelector<HTMLElement>("[aria-label=Markdown]")?.focus())} className="mt-0.5 mb-4 text-[16px] leading-6 text-casuro-dark/60 md:text-[14px] md:leading-[21px]" />
          <Body key={turn} body={now.body} onChange={(body) => set({ body })} onEditor={setEditor} />
        </div>
      </div>

      <AlertDialog open={asked !== null} onOpenChange={(open) => !open && setAsked(null)}>
        <AlertDialogContent aria-describedby={undefined} className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{asked === "stop" ? "Stop sharing" : "Delete"} {now.title.trim() || "this lesson"}?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={cn(asked === "remove" && "bg-destructive text-white hover:bg-destructive/90")} onClick={() => void run(asked === "stop" ? onStopSharing! : onRemove!)}>
              {asked === "stop" ? "Stop sharing" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

/** A lesson with more in it than the document shows is written as Markdown, for as long as it is open. */
function Body(props: { body: string; onChange: (body: string) => void; onEditor: (editor: Editor | null) => void }) {
  const [whole] = useState(() => keepsAll(props.body));
  if (whole) return <Steps {...props} />;
  return (
    <textarea
      aria-label="Markdown"
      value={props.body}
      spellCheck={false}
      onChange={(e) => props.onChange(e.target.value)}
      className="field-sizing-content min-h-60 w-full flex-1 resize-none bg-transparent font-mono text-[16px] leading-6 text-casuro-dark outline-hidden md:text-[13px] md:leading-5"
    />
  );
}

/** One line of the document. Return goes on to the next. */
function Line({ label, value, max, autoFocus, onChange, onEnter, className }: { label: string; value: string; max: number; autoFocus?: boolean; onChange: (value: string) => void; onEnter?: () => void; className: string }) {
  const next = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (onEnter) onEnter();
    else (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
  };
  return (
    <input
      aria-label={label}
      placeholder={label}
      value={value}
      maxLength={max}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={next}
      className={cn("w-full min-w-0 bg-transparent text-casuro-dark outline-hidden placeholder:text-casuro-dark/35", className)}
    />
  );
}

/** Shift and Return in a step begins what is said about it, a paragraph of its own. */
const Notes = Extension.create({
  name: "notes",
  priority: 1000,
  addKeyboardShortcuts: () => ({ "Shift-Enter": ({ editor }) => editor.isActive("listItem") && editor.commands.splitBlock() }),
});

function Steps({ body, onChange, onEditor }: { body: string; onChange: (body: string) => void; onEditor: (editor: Editor | null) => void }) {
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      ...DOCUMENT,
      Placeholder.configure({ placeholder: ({ editor: e }) => (e.getText().trim() ? "" : "First step"), includeChildren: true, showOnlyCurrent: false }),
      Notes,
    ],
    // A new one begins at its first step: Return goes to the next.
    ...(body.trim() ? { content: body, contentType: "markdown" as const } : { content: "<ol><li><p></p></li></ol>" }),
    editorProps: { attributes: { class: "lesson-text focus:outline-none", "aria-label": "Steps", role: "textbox", "aria-multiline": "true" } },
    onUpdate: ({ editor: e }) => onChange(tidy(e.getMarkdown())),
  });
  useEffect(() => {
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);
  return <EditorContent editor={editor} className="lesson-editor flex flex-1 flex-col [&>div]:flex-1" />;
}

function Tools({ editor }: { editor: Editor }) {
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({ steps: e.isActive("orderedList"), list: e.isActive("bulletList"), heading: e.isActive("heading"), bold: e.isActive("bold") }),
  });
  const chain = () => editor.chain().focus();
  return (
    <div role="toolbar" aria-label="Formatting" className="flex shrink-0 gap-0.5">
      <Tool label="Numbered list" active={on.steps} onClick={() => chain().toggleOrderedList().run()}><ListNumbers className="size-4 md:size-3.5" /></Tool>
      <Tool label="List" active={on.list} onClick={() => chain().toggleBulletList().run()}><ListBullets className="size-4 md:size-3.5" /></Tool>
      <Tool label="Heading" active={on.heading} onClick={() => chain().toggleHeading({ level: 2 }).run()}><TextH className="size-4 md:size-3.5" /></Tool>
      <Tool label="Bold" active={on.bold} onClick={() => chain().toggleBold().run()}><TextB weight="bold" className="size-4 md:size-3.5" /></Tool>
    </div>
  );
}

function Tool({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(LINE, "flex size-9 cursor-pointer md:size-7 items-center justify-center text-casuro-dark/70 outline-hidden transition-colors hover:bg-casuro-muted hover:text-casuro-dark focus-visible:ring-2 focus-visible:ring-casuro-dark/25", active && "bg-casuro-muted text-casuro-dark")}
    >
      {children}
    </button>
  );
}
