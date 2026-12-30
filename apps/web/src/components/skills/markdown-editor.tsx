"use client";

import { useEffect, type ReactNode } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "@tiptap/markdown";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  Code,
  CodeBlock,
  ListBullets,
  ListNumbers,
  Minus,
  Quotes,
  TextB,
  TextHOne,
  TextHThree,
  TextHTwo,
  TextItalic,
} from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";

// A markdown document edited as rich text: TipTap with its Markdown
// extension, so what is saved is the markdown an agent reads, and what is
// shown is the document it describes. Headings, emphasis, lists, quotes
// and code are all a skill needs.

export function useMarkdownEditor({
  markdown,
  editable,
  placeholder,
  onChange,
}: {
  markdown: string;
  editable: boolean;
  placeholder?: string;
  onChange?: (markdown: string) => void;
}) {
  const editor = useEditor({
    immediatelyRender: false,
    editable,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false }, underline: false }),
      Placeholder.configure({ placeholder: placeholder ?? "" }),
      Markdown,
    ],
    // Empty markdown parses to a document with no paragraph, which leaves
    // nothing to type into or hang the placeholder on: start from the
    // default empty document instead.
    ...(markdown.trim() ? { content: markdown, contentType: "markdown" as const } : {}),
    editorProps: { attributes: { class: "skill-markdown focus:outline-none" } },
    onUpdate: ({ editor }) => onChange?.(tidyMarkdown(editor.getMarkdown())),
  });
  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);
  return editor;
}

/**
 * The editor's markdown without its placeholders for empty blocks: an
 * empty paragraph or list item is written as `&nbsp;`, which an agent
 * would read as text. Runs of blank lines collapse to one.
 */
export function tidyMarkdown(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => !/^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:&nbsp;|\u00a0)\s*$/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Replace the document, as when a SKILL.md is imported or its source edited. */
export function setMarkdown(editor: Editor | null, markdown: string) {
  editor?.commands.setContent(markdown, { contentType: "markdown", emitUpdate: true });
}

export function MarkdownEditor({ editor, className }: { editor: Editor | null; className?: string }) {
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      {editor?.isEditable && <Toolbar editor={editor} />}
      <div className="min-h-0 flex-1 overflow-y-auto my-scroll">
        <EditorContent editor={editor} className="skill-editor h-full" />
      </div>
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive("heading", { level: 1 }),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      code: e.isActive("code"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      codeBlock: e.isActive("codeBlock"),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-wrap items-center gap-0.5 border-b border-casuro-dark/10 px-3 py-1.5"
    >
      <Tool label="Heading 1" active={state.h1} onClick={() => chain().toggleHeading({ level: 1 }).run()}>
        <TextHOne className="size-4" />
      </Tool>
      <Tool label="Heading 2" active={state.h2} onClick={() => chain().toggleHeading({ level: 2 }).run()}>
        <TextHTwo className="size-4" />
      </Tool>
      <Tool label="Heading 3" active={state.h3} onClick={() => chain().toggleHeading({ level: 3 }).run()}>
        <TextHThree className="size-4" />
      </Tool>
      <Divider />
      <Tool label="Bold" active={state.bold} onClick={() => chain().toggleBold().run()}>
        <TextB className="size-4" weight="bold" />
      </Tool>
      <Tool label="Italic" active={state.italic} onClick={() => chain().toggleItalic().run()}>
        <TextItalic className="size-4" />
      </Tool>
      <Tool label="Inline code" active={state.code} onClick={() => chain().toggleCode().run()}>
        <Code className="size-4" />
      </Tool>
      <Divider />
      <Tool label="Bulleted list" active={state.bullet} onClick={() => chain().toggleBulletList().run()}>
        <ListBullets className="size-4" />
      </Tool>
      <Tool label="Numbered list" active={state.ordered} onClick={() => chain().toggleOrderedList().run()}>
        <ListNumbers className="size-4" />
      </Tool>
      <Tool label="Quote" active={state.quote} onClick={() => chain().toggleBlockquote().run()}>
        <Quotes className="size-4" />
      </Tool>
      <Tool label="Code block" active={state.codeBlock} onClick={() => chain().toggleCodeBlock().run()}>
        <CodeBlock className="size-4" />
      </Tool>
      <Tool label="Divider" onClick={() => chain().setHorizontalRule().run()}>
        <Minus className="size-4" />
      </Tool>
      <div className="ml-auto flex items-center gap-0.5">
        <Tool label="Undo" disabled={!state.canUndo} onClick={() => chain().undo().run()}>
          <ArrowCounterClockwise className="size-4" />
        </Tool>
        <Tool label="Redo" disabled={!state.canRedo} onClick={() => chain().redo().run()}>
          <ArrowClockwise className="size-4" />
        </Tool>
      </div>
    </div>
  );
}

function Tool({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex size-8 items-center justify-center rounded-md text-casuro-dark/70 transition-colors hover:bg-casuro-muted hover:text-casuro-dark disabled:pointer-events-none disabled:opacity-30",
        active && "bg-casuro-muted text-casuro-dark",
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span aria-hidden className="mx-1 h-5 w-px bg-casuro-dark/10" />;
}
