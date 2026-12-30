import type { ReactNode } from "react";
import { useStill } from "./panels/ended";
import { ask, useMate } from "./panes";

/** A mate's picture that opens its edit window. For whoever is no mate of this person's, an app's builder too, or cannot be edited now, it is the picture alone. */
export function EditFace({ mateId, children }: { mateId: string; children: ReactNode }) {
  const mate = useMate(mateId), still = useStill(mate?.home);
  if (!mate || mate.problem || still) return children;
  return <button type="button" aria-label={`Edit ${mate.name}`} title={`Edit ${mate.name}`} onClick={() => ask({ what: "edit", mateId })} className="block shrink-0 cursor-pointer rounded-[28%] transition-shadow hover:ring-2 hover:ring-tint/25 focus-visible:outline-offset-2">{children}</button>;
}
