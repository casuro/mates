"use client";

import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** A field as the sign-in page draws it. */
export function TeamInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <Input className={cn("rounded-lg bg-background text-[14px] shadow-none md:text-[14px]", className)} {...props} />;
}

/** A field with its name over it, for a form with several. */
export function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block px-0.5 text-[13px] leading-4 text-casuro-dark/60">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

/** What went wrong, under the field it went wrong in. */
export function Refused({ children }: { children?: ReactNode }) {
  return children ? (
    <p role="alert" className="px-0.5 text-[13px] leading-5 text-destructive">
      {children}
    </p>
  ) : null;
}

/** Copies `text`, and says so for a moment. */
export function CopyButton({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
      className={cn("shrink-0 cursor-pointer rounded-md px-2 py-1 text-[13px] font-medium text-casuro-dark transition-colors hover:bg-casuro-dark/6 focus-visible:ring-2 focus-visible:ring-casuro-dark/20 focus-visible:outline-none", className)}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** An address to take elsewhere: read, never typed. */
export function CopyLine({ text, label, className }: { text: string; label: string; className?: string }) {
  return (
    <div className={cn("flex h-9 items-center gap-1 rounded-lg bg-casuro-dark/5 pr-1 pl-3", className)}>
      <span aria-label={label} title={text} className="min-w-0 flex-1 truncate text-[13px] text-casuro-dark select-all">
        {text}
      </span>
      <CopyButton text={text} />
    </div>
  );
}
