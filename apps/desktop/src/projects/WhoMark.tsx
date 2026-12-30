import grokBot from "../agents/grok-bot.svg?inline";
import muse from "../agents/muse.svg?inline";
import openai from "../makers/openai.svg?inline";
import { Avatar, Picture } from "../Avatar";
import { cn } from "../lib";
import type { OutsideKind, Who } from "../types";

/** `ink`: drawn in black, so light in the dark. */
const MARKS: Record<string, { src: string; ink?: boolean } | undefined> = { grok_bot: { src: grokBot, ink: true }, muse: { src: muse }, dots: { src: openai, ink: true } };

/** An agent outside Casuro, for its mark, where only its name and kind are known. */
export const agentWho = ({ agent, kind }: { agent: string; kind: OutsideKind | null }): Who => ({ kind: "outside", id: agent, name: agent, ...(kind ? { agentKind: kind } : {}) });

/** A person's picture, a mate's face or an agent's mark, all in one shape. */
export function WhoMark({ who, size = 16 }: { who: Who; size?: number }) {
  if (who.kind === "mate") return <Avatar face={who.character ?? ""} avatar={who.avatar} size={size} />;
  // A kind this version does not know yet has no mark: the plain picture, as a person has.
  const mark = who.kind === "outside" && who.agentKind ? MARKS[who.agentKind] : undefined;
  if (!mark) return <Picture of={{ name: who.name, picture: who.imageUrl ?? null }} size={size} />;
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center bg-tint/14" style={{ width: size, height: size, borderRadius: size * 0.28 }}>
      <img src={mark.src} alt="" draggable={false} className={cn("object-contain", mark.ink && "dark:invert")} style={{ width: size * 0.72, height: size * 0.72 }} />
    </span>
  );
}
