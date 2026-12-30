import { Check, CircleNotch } from "@phosphor-icons/react/ssr";
import { cn } from "@/lib/utils";
import { RELEASE_STATUS_LABELS, type ReleaseStatus } from "../../logic";
import type { AppRelease } from "../../types";

// The steps a new version passes on its way live, in order. A restore
// starts an image that was built before, so it only has the last one.
const STEPS: ReleaseStatus[] = ["building", "migrating", "starting"];

// A version on its way: which step it is on, the ones behind it ticked.
export function ReleaseProgress({ release }: { release: AppRelease }) {
  const steps = release.rollbackOf ? (["starting"] as ReleaseStatus[]) : STEPS;
  const at = steps.indexOf(release.status);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px]" aria-live="polite">
      <span className="font-medium text-casuro-dark">
        {release.rollbackOf ? "Restoring" : "Publishing"} version {release.number}
      </span>
      <ol className="flex items-center gap-3">
        {steps.map((step, i) => (
          <li
            key={step}
            className={cn(
              "flex items-center gap-1 transition-colors duration-200",
              i < at ? "text-casuro-dark/55" : i === at ? "text-casuro-dark" : "text-casuro-dark/30",
            )}
          >
            {i < at ? (
              <Check className="size-3" />
            ) : i === at ? (
              <CircleNotch className="size-3 animate-spin" />
            ) : null}
            {RELEASE_STATUS_LABELS[step]}
          </li>
        ))}
      </ol>
    </div>
  );
}
