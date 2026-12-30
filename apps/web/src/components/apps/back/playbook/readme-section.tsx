"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { PICTURES_AS_LINKS } from "@/components/ai/picture-link";
import { ArrowCircleRight, FileText } from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";
import { PANEL } from "@/components/brand/corners";

/**
 * What the builder is asked when the owner wants a README: one written
 * from the app itself, for people who start their own copy of it, short
 * and in the same parts every time. It is a file in the app's code, so it
 * travels with the playbook and the copy's builder reads it.
 */
export const README_REQUEST = [
  "Write README.md at the root of the app, for people who start their own app from it as a playbook. Read the code and casuro.json first so it is true to the app.",
  "Keep it concise (well under 80 lines), in plain words, no code tour. Use these parts:",
  "1. What it does: two or three lines, and who uses it.",
  "2. What you need: each key in casuro.json's secrets, what it is for and where to get it (the exact page or console steps), and any outside account. Say which ones are optional and what stops working without them.",
  "3. Set up: the steps after starting, in order: keys to add in Secrets, outside settings (for example a webhook URL, written as <your app's address>/api/...), anything to fill in on first open.",
  "4. Using it: the main pages and what each is for.",
  "5. Good to know: limits, and costs billed by outside services.",
  "Never put a key's value, our own company's details or anyone's personal data in it. If README.md exists, bring it up to date instead. Then commit.",
].join("\n");

// The app's README as the Playbook panel shows it: read here, written by
// the builder (a message to its chat), saved with the playbook.
export function ReadmeSection({
  readme,
  canAsk,
  onAsk,
}: {
  readme: string | null;
  /** The builder can be asked (the app has a conversation). */
  canAsk: boolean;
  onAsk: () => void;
}) {
  return (
    <section aria-labelledby="playbook-readme" className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="playbook-readme" className="font-mono text-[11px] leading-4 text-casuro-dark/75">
          README
        </h2>
        <button
          type="button"
          disabled={!canAsk}
          onClick={onAsk}
          title={readme ? "Ask the builder to update it" : "Ask the builder to write it"}
          className="flex cursor-pointer items-center gap-1 rounded text-[13px] text-casuro-dark/55 outline-hidden transition-colors hover:text-casuro-dark focus-visible:ring-1 focus-visible:ring-casuro-dark/20 disabled:cursor-default disabled:opacity-40"
        >
          {readme ? "Ask mate to update" : "Ask mate to write"}
          <ArrowCircleRight className="size-4" />
        </button>
      </div>
      {readme ? (
        <div className={cn(PANEL, "max-h-[420px] overflow-y-auto bg-casuro-muted px-6 py-5")}>
          <div
            className={cn(
              "min-w-0 text-[13px] leading-[20px] text-casuro-dark",
              "[&_h1]:mb-2 [&_h1]:text-[17px] [&_h1]:font-medium [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-[14px] [&_h2]:font-medium",
              "[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:font-medium [&_p]:my-1.5 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5",
              "[&_li]:my-0.5 [&_a]:underline [&_a]:underline-offset-2 [&_strong]:font-medium",
              "[&_code]:rounded [&_code]:bg-background [&_code]:px-1 [&_code]:font-mono [&_code]:text-[12px] [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-background [&_pre]:p-3",
              "[&_table]:my-2 [&_table]:text-[12px] [&_td]:py-1 [&_td]:pr-4 [&_th]:py-1 [&_th]:pr-4 [&_th]:text-left [&_th]:font-medium",
            )}
          >
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={PICTURES_AS_LINKS}>{readme}</ReactMarkdown>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-center gap-2 rounded-xl bg-casuro-muted px-6 py-6 text-[12px] text-casuro-dark/55">
          <FileText className="size-4" weight="light" />
          No README yet
        </div>
      )}
    </section>
  );
}
