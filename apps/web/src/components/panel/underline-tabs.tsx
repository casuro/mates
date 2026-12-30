"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The underlined tabs under a page's hero: an app's Publish page (Versions,
// Code history, ...). One row of words on a hairline, the chosen one dark
// and underlined.

export function UnderlineTabs<Key extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
}: {
  /** What the tabs are of, for assistive technology. */
  label: string;
  tabs: readonly { key: Key; label: ReactNode }[];
  value: Key;
  onChange: (key: Key) => void;
  /** The chosen tab's content. */
  children: ReactNode;
}) {
  return (
    <div>
      <div role="tablist" aria-label={label} className="flex gap-5 border-b border-casuro-dark/8">
        {tabs.map(({ key, label: tabLabel }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={value === key}
            onClick={() => onChange(key)}
            className={cn(
              "-mb-px h-9 cursor-pointer border-b-[1.5px] text-[13px] outline-hidden transition-colors focus-visible:text-casuro-dark",
              value === key
                ? "border-casuro-dark font-medium text-casuro-dark"
                : "border-transparent text-casuro-dark/55 hover:text-casuro-dark",
            )}
          >
            {tabLabel}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="pt-5">
        {children}
      </div>
    </div>
  );
}
