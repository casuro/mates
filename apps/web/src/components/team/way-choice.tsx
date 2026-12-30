"use client";

import { Check, IdentificationBadge, Password } from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";
import type { SignInWay } from "./types";

const WAYS = [
  { way: "password", name: "Email and password", Icon: Password },
  { way: "provider", name: "Your own sign-in", Icon: IdentificationBadge },
] as const;

/** How the team signs in, one of two. */
export function WayChoice({ way, onChange }: { way: SignInWay; onChange: (way: SignInWay) => void }) {
  return (
    <div role="radiogroup" aria-label="How your team signs in" className="divide-y divide-casuro-dark/8 overflow-hidden rounded-xl border border-casuro-dark/10 bg-background">
      {WAYS.map(({ way: one, name, Icon }) => (
        <button
          key={one}
          type="button"
          role="radio"
          aria-checked={way === one}
          onClick={() => onChange(one)}
          className={cn(
            "flex h-12 w-full cursor-pointer items-center gap-3 px-4 text-left text-[14px] transition-colors focus-visible:bg-casuro-dark/5 focus-visible:outline-none",
            way === one ? "font-medium text-casuro-dark" : "text-casuro-dark/65 hover:text-casuro-dark",
          )}
        >
          <Icon className="size-[18px] shrink-0" />
          <span className="flex-1">{name}</span>
          {way === one && <Check className="size-4 shrink-0" weight="bold" />}
        </button>
      ))}
    </div>
  );
}
