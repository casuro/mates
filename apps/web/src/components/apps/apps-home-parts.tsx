"use client";

import { CaretRight } from "@phosphor-icons/react/ssr";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { APP_BUILDER_CHARACTER } from "@/components/apps/app-builder-chat";
import { cn } from "@/lib/utils";
import { CARD } from "@/components/brand/corners";

// Parts of the Apps home (app/apps/page.tsx): the box's picker with no mate
// picked, and the suggestions.

// What to offer a workspace with no apps yet: each starts an app with its
// description, as if it had been typed.
export const SUGGESTIONS = [
  { title: "Team lunch orders", about: "Everyone adds their order for Friday", prompt: "An app where our team adds their lunch order for Friday, and admins can see and clear the list." },
  { title: "Product waitlist", about: "Sign-ups with an inbox for the team", prompt: "A waitlist where people leave their name and email, and our team sees who signed up and marks who was invited." },
  { title: "Team directory", about: "Who is who, searchable", prompt: "A directory of our team: each person's name, role, team and location, searchable, with admins able to edit." },
];

// The box's picker while no mate is picked: Casuro's own builder.
export const ANY_BUILDER = {
  label: "Builder",
  icon: <MateAvatar name="Builder" shape={APP_BUILDER_CHARACTER} size={16} />,
  hint: "Pick a mate and start building",
  invite: "to choose a mate",
};

/** The suggestions as one slab of rows; picking one hands back its description. */
export function AppSuggestions({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className={cn(CARD, "overflow-hidden bg-casuro-muted")}>
      {SUGGESTIONS.map((suggestion, i) => (
        <button
          key={suggestion.title}
          type="button"
          onClick={() => onPick(suggestion.prompt)}
          className={cn(
            "group flex h-12 w-full cursor-pointer items-center gap-3 px-4 text-left transition-colors hover:bg-casuro-dark/[0.04]",
            i > 0 && "border-t border-casuro-dark/[0.06]",
          )}
        >
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-[13px] font-medium text-casuro-dark">{suggestion.title}</span>
            <span className="hidden min-w-0 truncate text-xs text-casuro-dark/50 sm:block">{suggestion.about}</span>
          </span>
          <CaretRight className="size-3.5 shrink-0 text-casuro-dark/35 transition-transform group-hover:translate-x-0.5" />
        </button>
      ))}
    </div>
  );
}
