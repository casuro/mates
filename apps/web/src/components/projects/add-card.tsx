"use client";

import { useRef, useState } from "react";
import { BOARD_LIMITS, type BoardPeople, type Who } from "@/lib/project-board";
import { BLOCK } from "@/components/brand/corners";
import { cn } from "@/lib/utils";
import { AssigneePicker } from "./assignee-picker";

/**
 * A card made in one line: type and press Enter, with who does it picked in
 * the same line. It stays open for the next one, and goes on Escape or when
 * it is left empty.
 */
export function AddCard({
  people,
  onAdd,
  onClose,
}: {
  people: BoardPeople;
  /** Resolves false when the card was not made, which gives the words back. */
  onAdd: (title: string, assignee: Who | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState<Who | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const line = useRef<HTMLFormElement>(null);

  const add = async () => {
    const words = title.trim();
    if (!words) return;
    setTitle("");
    if (!(await onAdd(words, assignee))) setTitle((now) => now || words);
  };

  return (
    <form
      ref={line}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
      onKeyDown={(e) => {
        // Not the picker's own Escape, which closes its list.
        if (e.key === "Escape" && line.current?.contains(e.target as Node)) onClose();
      }}
      onBlur={() => {
        // Looked at once the focus has settled: the picker's list is outside the line, and not leaving it.
        requestAnimationFrame(() => {
          const at = document.activeElement;
          if (!line.current || input.current?.value.trim() || line.current.contains(at)) return;
          if (line.current.querySelector('[aria-expanded="true"]')) return;
          onClose();
        });
      }}
      className={cn(BLOCK, "flex h-9 items-center gap-1 border border-casuro-dark/25 bg-popover pr-1 pl-2.5")}
    >
      <input
        ref={input}
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={BOARD_LIMITS.TITLE_MAX}
        placeholder="New card"
        aria-label="New card"
        enterKeyHint="done"
        // 16px on a phone, or iOS zooms the page into the field.
        className="min-w-0 flex-1 bg-transparent text-base text-casuro-dark outline-hidden placeholder:text-casuro-dark/45 md:text-[13px]"
      />
      <AssigneePicker
        compact
        value={assignee}
        people={people}
        onChange={(who) => {
          setAssignee(who);
          requestAnimationFrame(() => input.current?.focus());
        }}
      />
    </form>
  );
}
