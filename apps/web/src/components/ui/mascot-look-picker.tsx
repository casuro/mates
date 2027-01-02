"use client";

import { PencilSimple, Sparkle, UploadSimple } from "@phosphor-icons/react/ssr";
import { MateMascot } from "@/components/ui/mate-mascot";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { MASCOT_CHARACTERS } from "../../../convex/lib/agentLooks";
import type { OwnAvatar } from "@/lib/own-avatar";
import { cn } from "@/lib/utils";

const OFFER =
  "flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-casuro-dark/[0.06] text-[13px] font-medium text-casuro-dark transition-colors hover:bg-casuro-dark/10";

/**
 * A mate's face as its own look picker, for its edit dialog: one of the
 * animals, or an avatar of its own (`avatar`), from here with
 * Generate or Upload. Choosing an animal takes the avatar off again.
 */
export function MascotLookPicker({
  shape,
  label,
  size = 40,
  disabled = false,
  avatar,
  onGenerate,
  onUpload,
  onBuiltIn,
  onChange,
}: {
  /** The animal it is. */
  shape: string;
  label: string;
  size?: number;
  disabled?: boolean;
  /** A mate's own avatar, which it wears in place of the animal. */
  avatar?: OwnAvatar | null;
  /** Offers Generate, which makes a mate its own avatar. */
  onGenerate?: () => void;
  /** Offers Upload, for pictures of the person's own. */
  onUpload?: () => void;
  /** An animal was chosen, in place of its own avatar. */
  onBuiltIn?: () => void;
  onChange: (shape: string) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title="Choose a character"
          aria-label={`Change how ${label} looks`}
          className="relative block cursor-pointer rounded-full transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:scale-100"
        >
          <MateMascot size={size} frozen shape={shape} avatar={avatar} label={label} />
          <span className="absolute -bottom-1 -right-1 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-casuro-muted ring-2 ring-background">
            <PencilSimple weight="duotone" className="h-3 w-3 text-casuro-dark" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[18.5rem] rounded-2xl p-3" align="start">
        <div className="grid grid-cols-4 gap-1">
          {MASCOT_CHARACTERS.map((c) => {
            const worn = !avatar && shape === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={worn}
                onClick={() => {
                  onChange(c.id);
                  onBuiltIn?.();
                }}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl border px-0.5 py-1.5 text-[11px] transition-colors hover:bg-casuro-muted",
                  worn ? "border-casuro-dark" : "border-transparent",
                )}
              >
                <MateMascot size={44} frozen shape={c.id} label={c.label} />
                {c.label}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex gap-1.5 empty:hidden">
          {onGenerate && (
            <PopoverClose asChild>
              <button type="button" onClick={onGenerate} className={OFFER}>
                <Sparkle className="size-4" />
                Generate
              </button>
            </PopoverClose>
          )}
          {onUpload && (
            <PopoverClose asChild>
              <button type="button" onClick={onUpload} className={OFFER}>
                <UploadSimple className="size-4" />
                Upload
              </button>
            </PopoverClose>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
