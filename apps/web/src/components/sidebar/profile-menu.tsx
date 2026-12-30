"use client";

import * as React from "react";
import { useClerk, useUser } from "@clerk/nextjs";
import { useNextStep } from "nextstepjs";
import { HandWaving, Path, SignOut, UserCircle } from "@phosphor-icons/react/ssr";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSidebar } from "@/components/ui/sidebar";
import { CASURO_TOUR } from "@/components/tour/steps";
import { useUserJot } from "@/components/userjot/userjot-provider";
import { ThemeSubmenu } from "./theme-menu";

/** Icon, then label, with room between. */
const ITEM = "cursor-pointer gap-2.5";

/**
 * Your picture at the foot of the icon strip, and what is yours behind it:
 * your account, the theme, the tour, feedback, and signing out. They live
 * here rather than on the strip, which keeps to where you go.
 */
export function ProfileMenu() {
  const { user } = useUser();
  const { openUserProfile, signOut } = useClerk();
  const { startNextStep } = useNextStep();
  const { setOpen } = useSidebar();
  const userJot = useUserJot();

  const name = user?.fullName || user?.username || "Your account";
  const email = user?.primaryEmailAddress?.emailAddress;
  const initials = (user?.firstName?.[0] ?? "") + (user?.lastName?.[0] ?? "");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Your account"
        className="flex size-8 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        {user?.imageUrl ? (
          // Clerk's own picture, the account tile's size and corners.
          // eslint-disable-next-line @next/next/no-img-element -- a remote avatar at 28px; next/image would need Clerk's hosts configured for nothing
          <img src={user.imageUrl} alt="" className="size-7 rounded-md object-cover" />
        ) : (
          <span className="flex size-7 items-center justify-center rounded-md bg-casuro-muted text-[11px] font-medium text-casuro-dark">
            {initials || "?"}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end" sideOffset={8} className="w-60">
        <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
          <span className="truncate text-sm font-medium text-casuro-dark">{name}</span>
          {email && <span className="truncate text-xs text-casuro-dark/55">{email}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem className={ITEM} onSelect={() => openUserProfile()}>
          <UserCircle weight="light" className="size-4" />
          Manage account
        </DropdownMenuItem>
        <ThemeSubmenu className={ITEM} />
        <DropdownMenuItem
          className={ITEM}
          onSelect={() => {
            setOpen(true);
            startNextStep(CASURO_TOUR);
          }}
        >
          <Path weight="light" className="size-4" />
          Take the tour
        </DropdownMenuItem>
        {userJot.enabled && (
          // The feedback board, not the widget's home: home leads with
          // release notes.
          <DropdownMenuItem className={ITEM} onSelect={() => userJot.open({ to: "feedback" })}>
            <HandWaving weight="light" className="size-4" />
            Give feedback
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem className={ITEM} onSelect={() => signOut()}>
          <SignOut weight="light" className="size-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
