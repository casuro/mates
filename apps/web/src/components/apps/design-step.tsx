"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { PICTURES_AS_LINKS } from "@/components/ai/picture-link";

// The data model in plain words, as the builder wrote it down: shown in the
// app's Data model panel, and when an update of a published app would
// change it, in the Publish panel for its owner to confirm.

/** The data model as the builder wrote it, in the page's own type. */
export function DataModelText({ text }: { text: string }) {
  return (
    <div className="space-y-3 text-[14px] leading-6 break-words text-casuro-dark [&_code]:rounded [&_code]:bg-casuro-muted [&_code]:px-1 [&_h1]:text-base [&_h1]:font-medium [&_h2]:text-[15px] [&_h2]:font-medium [&_h3]:font-medium [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:w-full [&_table]:text-[13px] [&_td]:border-t [&_td]:border-casuro-dark/8 [&_td]:py-1.5 [&_td]:pr-3 [&_th]:py-1.5 [&_th]:pr-3 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={PICTURES_AS_LINKS}>{text}</ReactMarkdown>
    </div>
  );
}
