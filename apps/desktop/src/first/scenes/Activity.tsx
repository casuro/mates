import type { ReactNode } from "react";
import { Part, Row } from "../../Activity";
import { Avatar } from "../../Avatar";
import { cn } from "../../lib";
import { NeedCard } from "../../NeedsCard";
import type { ActivityRow, Mate, Need } from "../../types";
import { AppWindow } from "../AppWindow";
import { ADA, item, IVY, LAST, STATE, THEO, withMate } from "../made-up";
import { FULL, Pointer, Stage, useFilm, type SceneProps } from "../stage";

const now = Date.now(), MIN = 60_000, evening = new Date(now - 24 * 60 * MIN).setHours(17, 42);
const row = (mate: Mate, at: number, title: string, text: string, kind: ActivityRow["kind"] = "done") => ({ mate, row: { id: title, at, mateId: mate.id, kind, title, text } });
const ORDERED = row(THEO, now, "Order more boxes", "The boxes come on Monday."), PAID = row(ADA, now - MIN, "Pay the packing invoices", "Paid all three, $1,120."), READY = row(IVY, now - 3 * MIN, "Get Sam ready for Monday", "Sam has a laptop and a desk.");
const EARLIER = [READY, row(IVY, now - 18 * MIN, "Move the call with Otter Supply", "Moved it to Thursday at 10."), row(ADA, now - 95 * MIN, "Close December", "December is closed.", "routine")];
const YESTERDAY = [row(THEO, evening, "Count the stock", "All counted. Boxes run low."), row(ADA, evening - 80 * MIN, "Welcome Sam", "Sam starts on Monday.")];
const NEED: Need = { id: "scene-need", mateId: THEO.id, at: now, kind: "question", title: "Order more boxes?", why: "There are 40 left, enough for two days.", choices: ["Yes, order 200", "Not now"] };
/** The last each said, as far as it has come. */
const said = (at: number) => ({
  ...LAST, [IVY.id]: item("a1", "mate", "Sam has a laptop and a desk.", 3), [ADA.id]: at >= 1 ? item("a3", "mate", "Paid all three, $1,120.", 1) : LAST[ADA.id],
  [THEO.id]: at >= 5 ? item("a4", "mate", "The boxes come on Monday.") : at >= 2 ? item("a6", "mate", "Order more boxes?") : item("a5", "mate", "All counted. Boxes run low.", 1020),
});

/** Waits: the window and one more thing done, one that asks, the pointer, its press, and it is done. */
const FILM = [1200, 1400, 1300, 900, 250];
/** What comes in while the person looks: something done, and something that wants a yes. */
export default function Activity({ playing }: SceneProps) {
  const at = useFilm(FILM, playing), asks = at >= 2 && at < 5, done = at >= 5;
  const state = withMate(THEO, asks ? { ...STATE, needs: [NEED] } : STATE);
  return (
    <Stage camera={FULL} width={844}>
      <AppWindow state={state} tabs={["activity"]} last={said(at)}>
        {/* The page itself (Activity.tsx), with room made for what comes. */}
        <div className="min-h-0 flex-1 overflow-hidden px-4 pt-3 pb-6 [scrollbar-gutter:stable_both-edges]">
          <div className="mx-auto max-w-[640px]">
            <Room on={asks}><div className="pb-8"><Part title="Waiting for you">{at >= 2 && <NeedCard need={NEED} mate={THEO} onMate={() => {}} />}</Part></div></Room>
            <Part title="Today"><ul className="-mx-2">
              <Room on={done}><Done {...ORDERED} /></Room><Room on={at >= 1}><Done {...PAID} /></Room>
              {EARLIER.map((r) => <Done key={r.row.id} {...r} />)}
            </ul></Part>
            {/* Out of view while there is less room, and not cut by its end. */}
            <Room on={!asks}><div className="pt-6"><Part title="Yesterday"><ul className="-mx-2">{YESTERDAY.map((r) => <Done key={r.row.id} {...r} />)}</ul></Part></div></Room>
          </div>
        </div>
      </AppWindow>
      <Pointer {...(at >= 3 ? { x: 300, y: 187 } : { x: 520, y: 420 })} press={at === 4} hidden={at < 2 || done} />
    </Stage>
  );
}

const Done = ({ mate, row }: { mate: Mate; row: ActivityRow }) => <Row row={row} who={mate.name} onOpen={() => {}} picture={<Avatar face={mate.face} size={28} />} />;
/** Opens and closes over its own height, so that what is below glides. */
const Room = ({ on, children }: { on: boolean; children: ReactNode }) => (
  <div className={cn("grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(.22,1,.36,1)]", on ? "grid-rows-[1fr]" : "grid-rows-[0fr] opacity-0")}>
    <div className="min-h-0 overflow-clip [overflow-clip-margin:3px]">{children}</div>
  </div>
);
