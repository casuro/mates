import Image from "next/image";
import { cn } from "@/lib/utils";

/** The mark of this edition (EDITIONS.md): while the app loads, over a visitor's rail and on the sign-in page. */
export function EditionMark({ className }: { className?: string }) {
  return <Image src="/mates-icon.png" alt="" width={128} height={128} priority className={cn("rounded-[22%]", className)} />;
}
