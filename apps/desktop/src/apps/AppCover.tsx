import { cn } from "../lib";
import type { AppRow } from "../types";
import { useCoverPicture } from "./data";

/** An app's picture: the top of its first page, or its first letter until there is one. A square with a mate's roundness, so the two lists line up. */
export function AppCover({ app, size, className }: { app: Pick<AppRow, "id" | "name" | "cover">; size: number; className?: string }) {
  const picture = useCoverPicture(app);
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center overflow-hidden bg-[light-dark(#dce6f1,#4a4a4a)] leading-none font-medium text-foreground/60", className)} style={{ width: size, height: size, borderRadius: size * 0.28, fontSize: size * 0.44 }}>
      {picture ? <img src={picture} alt="" draggable={false} className="size-full object-cover object-left-top" /> : app.name.trim().charAt(0).toUpperCase() || "A"}
    </span>
  );
}
