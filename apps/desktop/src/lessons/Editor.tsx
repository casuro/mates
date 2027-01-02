import { useEffect, useMemo, useState } from "react";
import { Extension } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor, useEditorState, type Editor as Writer } from "@tiptap/react";
import { Bold, Check, Code, Ellipsis, FileText, Heading, ListBullets, ListNumbers, Play, Share, Trash, Unlink } from "../icons";
import { Button, IconButton, Menu } from "../kit";
import { cn, errorText } from "../lib";
import type { LessonDraft } from "../types";
import { bodyOf, keepsAll, KNOWN, tidy } from "./markdown";

const TITLE = 120, DESCRIPTION = 300; // the app's limits (electron/lessons.cjs)

/** What is being written. It outlives the page, which goes when another tab comes to the front. */
export type Writing = { /** Another one for each lesson that is opened. */ key: number; first: LessonDraft; now: LessonDraft; /** The whole file, while that is what is written. */ file?: { first: string; now: string } };

/** One lesson as a document, or as the Markdown file it is. */
export function Editor({ of, changed, fresh, onChange, onSave, onStart, onShare, onStopSharing, onRemove }: { of: Writing; changed: boolean; /** Never saved. */ fresh: boolean; onChange: (w: Writing) => void; onSave: (l: LessonDraft) => Promise<void>; onStart?: () => void; /** True once its link is copied. */ onShare?: () => Promise<boolean>; /** Only for one that is shared. */ onStopSharing?: () => void; onRemove?: () => void }) {
  const api = window.api.mac!.lessons, { now, file } = of, [error, setError] = useState(""), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false), [writer, setWriter] = useState<Writer | null>(null);
  const ready = file ? !!file.now.trim() : !!(now.title.trim() && now.body.trim());
  const run = async (work: () => Promise<void>) => { if (busy) return; setBusy(true); setError(""); try { await work(); } catch (e) { setError(errorText(e)); } setBusy(false); };
  const read = async () => (file && file.now !== file.first ? await api.read(file.now) : now);
  const show = (to: "document" | "file") => { if ((to === "file") !== !!file) void run(async () => {
    if (to === "file") { const text = await api.file(now); onChange({ ...of, file: { first: text, now: text } }); } else { onChange({ ...of, now: await read(), file: undefined }); setLossy(false); }
  }); };
  const write = async () => { const draft = await read(); await onSave(draft); onChange({ ...of, first: draft, now: draft, ...(file && { file: { first: file.now, now: file.now } }) }); }, save = () => run(write);
  // One that the document would lose something of is its file, and stays it for as long.
  const [lossy, setLossy] = useState(() => !file && !keepsAll(now.body)), safe = useMemo(() => !file || keepsAll(bodyOf(file.now)), [file?.now]);
  useEffect(() => { if (lossy) show("file"); }, []);
  // What is shared is what is saved, so that is done first.
  const share = () => run(async () => { if (changed) await write(); setCopied(await onShare!()); });
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  return (
    <form aria-label={fresh ? "New lesson" : "Lesson"} className="flex min-h-0 min-w-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); if (ready && changed) void save(); }} onKeyDown={(e) => { if (e.key === "s" && e.metaKey) { e.preventDefault(); if (ready && changed) void save(); } }}>
      <div className="flex h-9 shrink-0 items-center gap-1 px-2">
        {writer && !file && <Tools writer={writer} />}
        <span className="min-w-0 flex-1 truncate text-right">{error && <span role="alert" title={error} data-selectable className="text-destructive">{error}</span>}</span>
        {onShare && <Button kind="quiet" small disabled={busy || !ready} onClick={() => void share()}>{copied ? <Check size={12} /> : <Share size={12} />}<span aria-live="polite">{copied ? "Link copied" : "Share"}</span></Button>}
        <Menu label="More" align="right" trigger={<Ellipsis size={14} />} items={[
          ...(file && !safe ? [] : [file ? { label: "Edit as document", icon: <FileText size={15} />, onPick: () => show("document") } : { label: "Edit as Markdown", icon: <Code size={15} />, onPick: () => show("file") }]),
          ...(onStopSharing ? [{ label: "Stop sharing", icon: <Unlink size={15} />, onPick: onStopSharing }] : []),
          ...(onRemove ? [{ label: "Delete", icon: <Trash size={15} />, danger: true, onPick: onRemove }] : []),
        ]} />
        {changed || !onStart ? <Button type="submit" small disabled={busy || !ready || !changed}>Save</Button> : <Button small onClick={onStart}><Play size={11} />Start</Button>}
      </div>
      {file ? <textarea autoFocus={!lossy} aria-label="Markdown" value={file.now} spellCheck={false} onChange={(e) => { setError(""); onChange({ ...of, file: { ...file, now: e.target.value } }); }} className="plain-focus mx-auto min-h-0 w-full max-w-[640px] flex-1 resize-none bg-transparent px-6 pt-4 pb-8 font-mono text-xs leading-5" />
        : !lossy && <Document now={now} set={(patch) => { setError(""); onChange({ ...of, now: { ...now, ...patch } }); }} fresh={fresh && !now.title} onWriter={setWriter} />}
    </form>
  );
}

/** Shift and Return in a step begins what is said about it, a paragraph of its own. */
const Notes = Extension.create({ name: "notes", priority: 1000, addKeyboardShortcuts: () => ({ "Shift-Enter": ({ editor: e }) => e.isActive("listItem") && e.commands.splitBlock() }) });

function Document({ now, set, fresh, onWriter }: { now: LessonDraft; set: (patch: Partial<LessonDraft>) => void; fresh: boolean; onWriter: (w: Writer | null) => void }) {
  const line = "plain-focus w-full min-w-0 bg-transparent text-foreground placeholder:text-muted-foreground/70";
  const writer = useEditor({
    extensions: [...KNOWN, Placeholder.configure({ placeholder: ({ editor: e }) => (e.getText().trim() ? "" : "First step"), includeChildren: true, showOnlyCurrent: false }), Notes],
    // A new one begins at its first step: Return goes to the next, Shift and Return to what is said about it.
    ...(now.body.trim() ? { content: now.body, contentType: "markdown" as const } : { content: "<ol><li><p></p></li></ol>" }),
    editorProps: { attributes: { class: "prose lesson-text plain-focus text-[13px]! leading-5!", "aria-label": "Lesson", role: "textbox", "aria-multiline": "true" } },
  });
  useEffect(() => {
    if (!writer) return;
    const wrote = () => set({ body: tidy(writer.getMarkdown()) });
    writer.on("update", wrote);
    return () => { writer.off("update", wrote); };
  }); // `set` is of this drawing
  useEffect(() => { onWriter(writer); return () => onWriter(null); }, [writer, onWriter]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-[640px] flex-col px-6 pt-4 pb-10">
        <input autoFocus={fresh} aria-label="Title" placeholder="Title" value={now.title} maxLength={TITLE} onChange={(e) => set({ title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.currentTarget.nextElementSibling as HTMLElement).focus(); } }} className={cn(line, "text-sm font-medium")} />
        <input aria-label="Description" placeholder="Description" value={now.description} maxLength={DESCRIPTION} onChange={(e) => set({ description: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); writer?.commands.setTextSelection(0); writer?.view.focus(); /* at once: the next key may be down before a frame is drawn */ } }} className={cn(line, "mb-3 text-[13px] leading-5 text-muted-foreground")} />
        <EditorContent editor={writer} className="flex flex-1 flex-col [&>div]:flex-1" />
      </div>
    </div>
  );
}

function Tools({ writer }: { writer: Writer }) {
  const on = useEditorState({ editor: writer, selector: ({ editor: e }) => ({ steps: e.isActive("orderedList"), list: e.isActive("bulletList"), heading: e.isActive("heading"), bold: e.isActive("bold") }) }), chain = () => writer.chain().focus();
  const tool = (is: boolean) => cn(is && "bg-accent text-foreground");
  return (
    <div role="toolbar" aria-label="Formatting" className="flex shrink-0 gap-0.5">
      <IconButton label="Numbered list" aria-pressed={on.steps} className={tool(on.steps)} onClick={() => chain().toggleOrderedList().run()}><ListNumbers size={14} /></IconButton>
      <IconButton label="List" aria-pressed={on.list} className={tool(on.list)} onClick={() => chain().toggleBulletList().run()}><ListBullets size={14} /></IconButton>
      <IconButton label="Heading" aria-pressed={on.heading} className={tool(on.heading)} onClick={() => chain().toggleHeading({ level: 2 }).run()}><Heading size={14} /></IconButton>
      <IconButton label="Bold" aria-pressed={on.bold} className={tool(on.bold)} onClick={() => chain().toggleBold().run()}><Bold size={14} /></IconButton>
    </div>
  );
}
