"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { TeamRole } from "./types";

export function RoleSelect({ value, onChange, label, disabled, className }: { value: TeamRole; onChange: (role: TeamRole) => void; label: string; disabled?: boolean; className?: string }) {
  return (
    <Select value={value} onValueChange={(role) => onChange(role as TeamRole)} disabled={disabled}>
      <SelectTrigger aria-label={label} className={cn("h-9 rounded-lg bg-background px-3 text-[13px] shadow-none data-[size=default]:h-9", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="member" className="text-[13px]">Member</SelectItem>
        <SelectItem value="admin" className="text-[13px]">Admin</SelectItem>
      </SelectContent>
    </Select>
  );
}
