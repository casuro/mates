import { signInNow } from "../Account";
import { isEnded, isOut } from "../cloud";
import { attempt } from "../lib";
import type { State } from "../types";
import { readShared } from "./data";

/** True once the lesson's link is on the clipboard. Signed out, it is the way in instead. */
export async function shareLesson(id: string, state: State): Promise<boolean> {
  if (isOut(state) || isEnded(state)) { signInNow(state); return false; }
  if (!(await attempt(window.api.mac!.lessons.share(id)))) return false;
  void readShared();
  return true;
}
