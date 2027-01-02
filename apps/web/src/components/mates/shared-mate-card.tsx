"use client";

import { useState, type ReactNode } from "react";
import { CaretLeft } from "@phosphor-icons/react/ssr";
import { Button } from "@/components/ui/button";
import { sayWhen, type MateFile } from "@/lib/mate-file";
import { avatarOfPicture } from "@/lib/own-avatar";
import { cn } from "@/lib/utils";
import { MateAvatar } from "./mate-avatar";
import { Row } from "./share-mate";

interface Part {
  title: string;
  /** All of it in one line. */
  line: string;
  entries: { title?: string; beside?: string; text?: string }[];
}

function partsOf({ job, knows, routines, lessons, apps }: MateFile): Part[] {
  const named = (names: string[]) => names.join(", ");
  return [
    { title: "Job", line: job, entries: [{ text: job }] },
    { title: "What it knows", line: named(knows), entries: knows.map((text) => ({ text })) },
    { title: "Routines", line: named(routines.map(({ name }) => name)), entries: routines.map(({ name, when, task }) => ({ title: name, beside: sayWhen(when).replace(/^e/, "E"), text: task })) },
    { title: "Lessons", line: named(lessons.map(({ title }) => title)), entries: lessons.map(({ title, description, body }) => ({ title, beside: description, text: body })) },
    { title: "Apps", line: named(apps.map(({ name }) => name)), entries: apps.map(({ name, url }) => ({ title: name, beside: url })) },
  ].filter(({ entries }) => entries.length > 0);
}

/**
 * A shared mate as one card, with a page in it for each part. The words are a
 * stranger's: each is shown as text, never as HTML, Markdown or a link.
 */
export function SharedMateCard({ mate, picture, children }: { mate: MateFile; picture: string | null; children: ReactNode }) {
  const [open, setOpen] = useState<Part | null>(null);
  return (
    <div className="w-full max-w-[400px] rounded-[28px] bg-background p-5 shadow-[0_1px_2px_rgba(16,18,26,0.04),0_16px_48px_rgba(16,18,26,0.07)]">
      {/* A part lies over the card, which keeps its size. */}
      <div className="relative">
        <div inert={open !== null} className={cn("pt-3", open && "invisible")}>
          <div className="flex flex-col items-center text-center">
            <span className="block size-[112px] overflow-hidden rounded-[28%] bg-casuro-muted">
              <MateAvatar name={mate.name} label="" shape={mate.face} avatar={avatarOfPicture(picture)} size={112} className="block" />
            </span>
            <h1 className="mt-4 max-w-full font-[family-name:var(--font-schibsted)] text-[28px] leading-8 font-medium tracking-[-0.02em] break-words text-balance">{mate.name}</h1>
            {mate.description && <p className="mt-1.5 max-w-[320px] text-[14px] leading-5 break-words text-pretty text-casuro-dark/60">{mate.description}</p>}
          </div>
          <ul className="mt-6 divide-y divide-casuro-dark/[0.06] overflow-hidden rounded-2xl bg-casuro-muted">
            {partsOf(mate).map((part) => (
              <Row key={part.title} title={part.title} line={part.line} onOpen={() => setOpen(part)} />
            ))}
          </ul>
        </div>
        {open && (
          <section aria-label={open.title} className="absolute inset-0 flex flex-col">
            <div className="flex h-8 shrink-0 items-center gap-1">
              <Button autoFocus variant="ghost" size="icon" aria-label="Back" onClick={() => setOpen(null)} className="-ml-1.5 size-8 rounded-full">
                <CaretLeft className="size-4" />
              </Button>
              <h2 className="truncate text-[15px] leading-5 font-medium">{open.title}</h2>
            </div>
            <ul tabIndex={0} aria-label={open.title} className="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-xl outline-none">
              {open.entries.map(({ title, beside, text }, i) => (
                <li key={i} className="rounded-xl bg-casuro-muted px-4 py-3 text-[14px] leading-5 break-words">
                  {title && <p>{title}</p>}
                  {beside && <p className="text-[13px] leading-[18px] text-casuro-dark/60">{beside}</p>}
                  {text && <p className={cn("whitespace-pre-wrap", title && "mt-2")}>{text}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <div className="mt-5">{children}</div>
    </div>
  );
}
