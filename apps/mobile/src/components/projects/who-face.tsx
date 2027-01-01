import { Avatar } from "@/components/avatar";
import { MateMascot } from "@/components/mate-mascot";
import type { Who } from "@/lib/projects";
import { AgentMark } from "./agent-mark";

/** Who made a card or does it, always beside the name. */
export function WhoFace({ who, size }: { who: Who; size: number }) {
  if (who.kind === "mate") return <MateMascot id={who.id} name={who.name} shape={who.character} size={size} />;
  if (who.kind === "outside") return <AgentMark kind={who.agentKind} size={size} />;
  return <Avatar uri={who.imageUrl} name={who.name || "?"} size={size} />;
}
