import { cn } from "../../lib";
import { AppWindow } from "../AppWindow";
import { item, LAST, THEO, withMate } from "../made-up";
import { FULL, Pointer, Stage, useFilm, useTyped, type SceneProps } from "../stage";

const SITE = "nordpack.example", ROWS = [["December", "$1,120"], ["November", "$980"], ["October", "$1,045"]];
const asked = item("c1", "user", "Get our invoices from Nordpack"), opened = item("c2", "step", `Opened ${SITE}`, -0.2), got = item("c3", "step", "Downloaded 3 invoices", -0.5), reply = item("c4", "mate", "Got all three, **$3,145** together. They are in your books.", -0.6);
/** The middle of the first button on the screen, and how far apart they are. */
const BUTTON = { x: 382, y: 120, apart: 52 };
/** Where the pointer lies when there is nothing to press: on no word. */
const REST = { x: 262, y: 234 };

/** Waits: the window, the address, the page, then to each button and a press, and the answer. */
const FILM = [500, 500, 1000, 700, 750, 300, 600, 300, 600, 300, 1200];
/** Theo at his own computer: he opens a supplier's page and saves what he was asked for. The sidebar is put away, so his chat and his screen have the window. */
export default function Computer({ playing }: SceneProps) {
  const at = useFilm(FILM, playing), address = useTyped(SITE, at >= 2, 42), done = at >= FILM.length;
  // At 5, 7 and 9 he presses; at 6, 8 and 10 it is saved, and he goes on to the next.
  const saved = Math.floor(Math.max(0, at - 4) / 2), press = at === 5 || at === 7 || at === 9;
  const theo = done ? THEO : { ...THEO, status: "working" as const, doing: at < 3 ? `Opening ${SITE}` : at < 10 ? "Downloading invoices" : "Adding them to your books" };
  // What somebody else's page looks like is not ours: the same in light and dark.
  const screen = (
    <div className="absolute inset-0 bg-[linear-gradient(160deg,#bcd7ea,#86b3d1)] text-sm text-[#10121a]">
      <div className="absolute inset-x-3 top-3 -bottom-2 overflow-clip rounded-lg bg-white shadow-lg">
        <div className="flex h-8 items-center gap-1.5 bg-[#e9eef5] px-3">
          {[0, 1, 2].map((n) => <i key={n} className="size-2 rounded-full bg-[#c3cedd]" />)}<span className="ml-2 h-[22px] flex-1 rounded-md bg-white px-2.5 leading-[22px]">{address}</span>
        </div>
        <div className={cn("px-4 pt-2.5 transition-opacity duration-300", at < 3 && "opacity-0")}>
          <p className="pb-1.5 text-base leading-6 font-semibold">Your invoices</p>
          {ROWS.map(([month, sum], n) => (
            <div key={month} className="flex h-13 items-center border-t border-[#e9eef5]">
              <span className="w-28 font-medium">{month}</span><span className="text-[#5a6274] tabular-nums">{sum}</span>
              <span className={cn("ml-auto flex h-8 w-[92px] items-center justify-center rounded-md font-medium transition-transform", n < saved ? "text-[#5a6274]" : "bg-[#10121a] text-white", press && n === saved && "scale-92")}>{n < saved ? "Saved" : "Download"}</span>
            </div>
          ))}
        </div>
      </div>
      <Pointer mate x={at < 4 || done ? REST.x : BUTTON.x} y={at < 4 || done ? REST.y : BUTTON.y + Math.min(2, saved) * BUTTON.apart} press={press} />
    </div>
  );
  return (
    <Stage camera={FULL} width={844}>
      <AppWindow state={withMate(theo)} tabs={[THEO.id]} sidebar={false} panel="computer" panelWidth={456} screen={screen}
        items={[asked, ...(at >= 3 ? [opened] : []), ...(at >= 10 ? [got] : []), ...(done ? [reply] : [])]} last={done ? { ...LAST, [THEO.id]: reply } : LAST} />
    </Stage>
  );
}
