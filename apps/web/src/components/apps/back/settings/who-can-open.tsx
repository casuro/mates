"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { toast } from "sonner";
import { CircleNotch, GlobeSimple, Hourglass, LockSimple, Prohibit, XCircle } from "@phosphor-icons/react/ssr";
import type { PhosphorIcon } from "@/components/agent-thread/agent-thread";
import { api } from "../../../../../convex/_generated/api";
import { errorMessage } from "@/components/apps/logic";
import type { AppRecord, AppVisibility } from "@/components/apps/types";
import { asAppId } from "@/components/apps/use-app";
import { cn } from "@/lib/utils";
import { PANEL } from "@/components/brand/corners";
import { PRODUCT_NAME } from "@/lib/site";

// Who can open the app: two choices side by side, and under them the
// launch check's state when there is one.
// Asking to be public shows as public while the check
// runs or waits for a person.

/** The line under the choices: what the launch check says, in its colour. */
type Status = { icon: PhosphorIcon; tone: string; spin?: boolean; text: string };

export function WhoCanOpen({ app }: { app: AppRecord }) {
  const appId = asAppId(app._id);
  const setVisibility = useMutation(api.microApps.publicApps.setVisibility);
  const launchState = useQuery(api.microApps.publicApps.launchState, { appId });
  const [changing, setChanging] = useState(false);

  const launch = launchState?.launch ?? null;
  const takenDown = launchState?.takenDown ?? null;
  const published = launchState?.published ?? false;
  const shown: AppVisibility =
    app.visibility === "public" || launch?.state === "checking" || launch?.state === "review" ? "public" : "private";
  const reasons = launch && launch.state !== "passed" && launch.state !== "checking" ? launch.reasons : [];
  const publicBlocked = Boolean(takenDown) || !published;

  const status: Status | null = takenDown
    ? { icon: Prohibit, tone: "text-destructive", text: `Taken down by ${PRODUCT_NAME}: ${takenDown.reason}` }
    : launch?.state === "checking"
      ? { icon: CircleNotch, tone: "text-casuro-cyan", spin: true, text: "Checking the published version. This takes a minute." }
      : launch?.state === "review"
        ? { icon: Hourglass, tone: "text-casuro-yellow", text: "Waiting for a person to look at it. It stays private until then." }
        : launch?.state === "refused"
          ? { icon: XCircle, tone: "text-destructive", text: `${PRODUCT_NAME} did not approve it.` }
          : null;

  const publicLine = !published
    ? "Publish the app first. The published version is what gets checked."
    : app.visibility === "public"
      ? "Anyone with the link. Your members can still sign in."
      : "Anyone with the link, after a quick safety check.";

  const change = async (value: string) => {
    if (value !== "public" && value !== "private") return;
    if (value === shown) return;
    setChanging(true);
    try {
      await setVisibility({ appId, visibility: value });
      if (value === "public") toast.success("Checking the app before it opens");
      else toast.success("Private again");
    } catch (e) {
      toast.error(errorMessage(e, "Could not change who can open it."));
    } finally {
      setChanging(false);
    }
  };

  return (
    <section aria-labelledby="settings-who" className="space-y-2.5">
      <h3 id="settings-who" className="font-mono text-[11px] leading-4 text-casuro-dark/75">
        Who can open it
      </h3>
      <RadioGroupPrimitive.Root
        value={shown}
        onValueChange={(value) => void change(value)}
        disabled={changing || launchState === undefined}
        aria-labelledby="settings-who"
        className="grid gap-2 sm:grid-cols-2"
      >
        <Choice
          value="private"
          icon={LockSimple}
          title="Private"
          line="Your workspace and the people you add, signed in."
          selected={shown === "private"}
        />
        <Choice
          value="public"
          icon={GlobeSimple}
          title="Public"
          line={publicLine}
          selected={shown === "public"}
          disabled={publicBlocked}
        />
      </RadioGroupPrimitive.Root>

      {status && (
        <div role="status" className="flex items-start gap-2 px-1 pt-1 text-[13px] leading-5 text-casuro-dark">
          <status.icon weight="regular" className={cn("mt-0.5 size-4 shrink-0", status.tone, status.spin && "animate-spin")} />
          <div className="min-w-0">
            <p>{status.text}</p>
            {reasons.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-casuro-dark/55">
                {reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * One choice, drawn as a card: a hairline when it is not chosen, the grey
 * fill when it is. Arrow keys move between the two, as in any radio group.
 */
function Choice({
  value,
  icon: Icon,
  title,
  line,
  selected,
  disabled,
}: {
  value: AppVisibility;
  icon: PhosphorIcon;
  title: string;
  line: string;
  selected: boolean;
  disabled?: boolean;
}) {
  return (
    <RadioGroupPrimitive.Item
      value={value}
      disabled={disabled}
      className={cn(
        PANEL,
        "flex min-h-[88px] cursor-pointer flex-col items-start gap-2 border p-3.5 text-left outline-hidden transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-casuro-dark/20 disabled:cursor-not-allowed",
        selected ? "border-transparent bg-casuro-muted" : "border-casuro-dark/10 bg-background hover:border-casuro-dark/20",
        disabled && !selected && "opacity-60 hover:border-casuro-dark/10",
        "data-[disabled]:cursor-not-allowed",
      )}
    >
      <span className="flex w-full items-center gap-2">
        <Icon weight={selected ? "regular" : "light"} className="size-4 shrink-0 text-casuro-dark" />
        <span className="text-[14px] font-medium text-casuro-dark">{title}</span>
        {/* The radio mark, so a choice reads as one of two. */}
        <span
          aria-hidden
          className={cn(
            "ml-auto flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
            selected ? "border-casuro-dark bg-casuro-dark" : "border-casuro-dark/25",
          )}
        >
          <RadioGroupPrimitive.Indicator className="size-1.5 rounded-full bg-background" />
        </span>
      </span>
      <span className="text-[12px] leading-[18px] text-casuro-dark/55">{line}</span>
    </RadioGroupPrimitive.Item>
  );
}
