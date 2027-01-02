// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/native-chat, its step and turn lines. See THIRD_PARTY_NOTICES.md.
import { useState } from "react";
import { Bot, Calendar, Check, ChevronRight, CircleHelp, Eye, FileText, Globe, ImageIcon, Loader, Mail, StillPen, StillRoutine, StillSearch, type Icon } from "./icons";
import { Avatar } from "./Avatar";
import { EditFace } from "./EditFace";
import { cn, elapsed, useNow } from "./lib";
import type { Item, Mate } from "./types";

// By the engine's own words for a step (electron/tools.cjs, agents/), then by where it was.
const ICONS: [RegExp, Icon][] = [
  [/^Ask(?:ed|ing) /, Bot], [/^(?:Look(?:ed|ing) at (?:your projects|the board)|Add(?:ed|ing) a card|Updat(?:ed|ing) a card)/, FileText],
  [/^Searched/, StillSearch], [/^(Noted|Tidied)/, StillPen], [/routine/, StillRoutine],
  [/^(?:Look(?:ed|ing) at its|Prepar(?:ed|ing) a) copy to share/, FileText], [/^(Wrote|Attached)|\.(pdf|docx?|xlsx?|csv|txt|md)$/, FileText], [/\bmail\.|\boutlook\.|\binbox\b|\bemails?\b/i, Mail], [/\bcalendar\b/i, Calendar], [/^Read (?!.*\w\.\w)/, FileText],
];

// An app's builder has sentences of its own (STEPS in electron/cloud/apps.cjs): what it did, then a file or a name, and whether it failed.
const BUILT: [RegExp, Icon][] = [
  [/^(?:Updated the app|Named the app)/, StillPen], [/^(?:Read the app|Data model saved|Declared a secret)/, FileText], [/^Searched (?:files|the web)/, StillSearch], [/^Read a page/, Globe],
  [/^(?:Ran a command|Checked the app|Saved a version|Preview restarted)/, Check], [/^Looked at the (?:app|models)/, Eye], [/^Made a picture/, ImageIcon], [/^(?:(?:Created|Removed) a sub-agent|.{1,60} has worked)/, Bot], [/^Asked you/, CircleHelp],
];
function builtOf(text: string) {
  const found = BUILT.find(([words]) => new RegExp(`${words.source}(?:: | \\(failed\\)$|$)`).test(text));
  if (!found) return null;
  const [, failed = ""] = / (\(failed\))$/.exec(text) ?? [], said = failed ? text.slice(0, -failed.length - 1) : text, at = said.indexOf(": ");
  return { icon: found[1], verb: at < 0 ? said : said.slice(0, at), subject: at < 0 ? "" : said.slice(at + 2), rest: failed };
}

/** "Opened mail.google.com/inbox" as what was done, to what, and the rest of it. */
export function partsOf(text: string): { verb: string; subject: string; rest: string } {
  const m = /^(Searched for|Made a routine:|Removed the routine|Noted:|\p{Lu}\p{L}+)\s+(.+)$/su.exec(text);
  if (!m) return { verb: text, subject: "", rest: "" };
  const verb = m[1].replace(/:$/, ""), what = m[2];
  if (verb === "Noted") return { verb, subject: "", rest: what };
  if (verb === "Made a routine") { const at = what.indexOf(", "); return at < 0 ? { verb, subject: what, rest: "" } : { verb, subject: what.slice(0, at), rest: what.slice(at + 2) }; }
  if (verb === "Searched for") return { verb, subject: what.replace(/^["\u201c](.*)["\u201d]$/s, "$1"), rest: "" };
  const site = /^(?:https?:\/\/)?(?:www\.)?([\w-]+(?:\.[\w-]+)+)(\/\S*)?$/.exec(what);
  return site ? { verb, subject: site[1], rest: site[2] === "/" ? "" : site[2] ?? "" } : { verb, subject: what, rest: "" };
}

/** Who a chat is with: a mate, or an app's builder. */
export type Talker = Pick<Mate, "id" | "name" | "face" | "avatar" | "status" | "doing" | "since">;

const row = "flex min-h-[26px] items-center gap-2 text-chat-foreground-faint";

export function Step({ item }: { item: Item }) {
  const built = builtOf(item.text), { verb, subject, rest } = built ?? partsOf(item.text), I = built?.icon ?? ICONS.find(([words]) => words.test(item.text))?.[1] ?? Globe;
  return (
    <li title={item.text} className={row}>
      <span className="flex size-4 shrink-0 items-center justify-center"><I size={15} /></span>
      <span data-selectable className="flex min-w-0 items-baseline gap-1.5">
        <span className={subject || rest ? "shrink-0" : "min-w-0 truncate"}>{verb}</span>
        {subject && <span className="min-w-0 truncate font-medium text-chat-foreground">{subject}</span>}
        {rest && <span className="min-w-0 truncate">{rest}</span>}
      </span>
    </li>
  );
}

const SHOWN = 4;
/** Steps in a row. Of a long run only the last few, until asked. */
export function Steps({ items }: { items: Item[] }) {
  const [all, setAll] = useState(false), hidden = all || items.length <= SHOWN + 1 ? 0 : items.length - SHOWN;
  return (
    <ol className="-my-[3px]">
      {hidden > 0 && (
        <li><button type="button" onClick={() => setAll(true)} className={cn(row, "rounded-md transition-colors hover:text-chat-foreground")}>
          <span className="flex size-4 items-center justify-center"><ChevronRight size={12} /></span>{hidden} earlier steps
        </button></li>
      )}
      {items.slice(hidden).map((s) => <Step key={s.id} item={s} />)}
    </ol>
  );
}

const lasted = (ms: number) => elapsed(Math.max(1000, ms)).replace(/ 00?[sm]$/, "");

/** The line over a reply: whose it is and how long it took, or takes. With steps under it, it folds them. */
export function Worked({ mate, worked, live, open, onToggle }: { mate: Talker; worked: number; /** The turn it is in now. */ live: boolean; open: boolean; onToggle?: () => void }) {
  const now = useNow(1000, live && mate.status === "working");
  const words = !live ? `Worked for ${lasted(worked)}` : mate.status === "waiting" ? "Waiting for you" : mate.since ? `Working for ${lasted(now - mate.since)}` : "Working";
  const inside = <span className="tabular-nums">{words}</span>, look = "flex min-h-6 w-fit items-center gap-1 text-chat-foreground-faint";
  return <div className="flex items-center gap-2"><EditFace mateId={mate.id}><Avatar face={mate.face} avatar={mate.avatar} size={24} /></EditFace>{onToggle ? (
    <button type="button" aria-expanded={open} onClick={onToggle} className={cn(look, "group/worked rounded-md transition-colors hover:text-chat-foreground focus-visible:outline-offset-2")}>
      {inside}<ChevronRight size={12} className={cn("transition-[opacity,rotate] duration-150", open && "rotate-90 opacity-0 group-hover/worked:opacity-100 group-focus-visible/worked:opacity-100")} />
    </button>
  ) : <div className={look}>{inside}</div>}</div>;
}

/** What it does at this moment, unless the last line above already says it. */
export function Doing({ mate, said }: { mate: Talker; said?: string }) {
  return (
    <div role="status" className="flex min-h-6 items-center gap-2 text-chat-foreground">
      <Loader size={16} className="shrink-0 animate-spin text-chat-foreground-faint" /><span className="min-w-0 truncate">{mate.doing && mate.doing !== said ? mate.doing : "Working"}</span>
    </div>
  );
}
