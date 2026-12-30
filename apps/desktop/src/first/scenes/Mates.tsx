import { AppWindow } from "../AppWindow";
import { ADA, IVY, item, LAST, THEO, withMate } from "../made-up";
import { FULL, Stage, useFilm, useTyped, type SceneProps } from "../stage";
import type { Item } from "../../types";

const ASK = "Chase the late invoices", REPLY = "Three were late, **$4,180** in all. I wrote to each of them:\n\n- Hollis & Co, 14 days\n- Bramble Cafe, 9 days\n- Otter Supply, 6 days";
const BEFORE = [item("m1", "user", "Is December done?", 96), LAST[ADA.id]];
const asked = item("m3", "user", ASK), steps = [item("m5", "step", "Read 12 invoices", -0.4), item("m6", "step", "Wrote 3 emails", -0.7)], reply = item("m7", "mate", REPLY, -0.8);
const DOING = ["Reading 12 invoices", "Writing 3 emails", "Finishing up"];

/** Waits: a look at the window, the words, sent, two steps and the answer. */
const FILM = [700, 700, 1500, 1200, 1200, 800];
/** Ada is asked for something in her own chat, does it, and says so. */
export default function Mates({ playing }: SceneProps) {
  const at = useFilm(FILM, playing), draft = useTyped(ASK, at >= 2, 48), sent = at >= 3, done = at >= FILM.length;
  const items: Item[] = [...BEFORE, ...(sent ? [asked] : []), ...steps.slice(0, Math.max(0, at - 3)), ...(done ? [reply] : [])];
  const ada = sent && !done ? { ...ADA, status: "working" as const, doing: DOING[at - 3] } : ADA;
  return (
    <Stage camera={FULL} width={844}>
      <AppWindow state={withMate(ada)} tabs={[ADA.id, THEO.id, IVY.id]} items={items} draft={sent ? "" : draft} last={done ? { ...LAST, [ADA.id]: reply } : LAST} />
    </Stage>
  );
}
