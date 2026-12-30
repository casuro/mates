"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Desktop, Moon, Sun } from "@phosphor-icons/react";
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";

// The Theme row of a menu at the foot of the sidebar: light, dark, or the
// system's. The profile menu has it for someone signed in, and the public
// sidebar's menu for a visitor who is not.

const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Desktop },
] as const;

const noSubscribe = () => () => {};

export function ThemeSubmenu({ className }: { className?: string }) {
  const { theme, resolvedTheme, setTheme } = useTheme();
  // The theme is only known in the browser; until then the row shows no
  // icon rather than one that may change a moment later.
  const mounted = React.useSyncExternalStore(noSubscribe, () => true, () => false);
  const ThemeIcon = resolvedTheme === "dark" ? Moon : Sun;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={className}>
        {mounted ? <ThemeIcon weight="light" className="size-4" /> : <span className="size-4" />}
        Theme
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-36">
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
          {THEMES.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem key={value} value={value} className="cursor-pointer">
              <Icon weight="light" className="size-4" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
