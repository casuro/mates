import { MatesMark } from "@/components/mates-mark";

/** What stands beside the model that picks a model for each message. Each edition has its own (EDITIONS.md). */
export function EditionMark({ size = 14 }: { size?: number }) {
  return <MatesMark size={size} />;
}
