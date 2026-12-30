"use client";

import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Buildings, GlobeHemisphereWest } from "@phosphor-icons/react/ssr";
import type { Icon } from "@phosphor-icons/react";
import { PRODUCT_NAME } from "@/lib/site";

export type Visibility = "organization" | "public";

const CHOICES: { value: Visibility; label: string; meta: string; icon: Icon }[] = [
  { value: "organization", label: "Workspace", meta: "Only people in this workspace can use it", icon: Buildings },
  { value: "public", label: "Public", meta: `Everyone on ${PRODUCT_NAME} can use it`, icon: GlobeHemisphereWest },
];

// Who can start an app from the playbook: one pill with both choices
// named, the picked one raised in white.
export function WhoPicker({
  value,
  onChange,
}: {
  value: Visibility;
  onChange: (value: Visibility) => void;
}) {
  return (
    <RadioGroupPrimitive.Root
      value={value}
      onValueChange={(next) => onChange(next as Visibility)}
      aria-label="Who can use the playbook"
      orientation="horizontal"
      className="flex h-8 items-center rounded-full bg-casuro-muted p-0.5"
    >
      {CHOICES.map(({ value: choice, label, meta, icon: ChoiceIcon }) => (
        <RadioGroupPrimitive.Item
          key={choice}
          value={choice}
          title={meta}
          className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] text-casuro-dark/55 outline-hidden transition-colors hover:text-casuro-dark focus-visible:ring-1 focus-visible:ring-casuro-dark/20 disabled:cursor-default disabled:opacity-40 data-[state=checked]:bg-background data-[state=checked]:font-medium data-[state=checked]:text-casuro-dark data-[state=checked]:shadow-sm"
        >
          <ChoiceIcon className="size-3.5" />
          {label}
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
