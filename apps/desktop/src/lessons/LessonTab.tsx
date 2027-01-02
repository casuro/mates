import { lazy, Suspense, useEffect, useState } from "react";
import { CloudOff } from "../icons";
import { Button } from "../kit";
import { attempt } from "../lib";
import { close, swap, useAppState } from "../panes";
import type { Lesson, LessonDraft } from "../types";
import { askLesson, erased, readLessons, setLessons, useLessons } from "./data";
import type { Writing } from "./Editor";
import { shareLesson } from "./share";

const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));
const same = (a: LessonDraft, b: LessonDraft) => a.title === b.title && a.description === b.description && a.body === b.body;
const isChanged = ({ now, first, file }: Writing) => !same(now, first) || (!!file && file.now !== file.first);
const draftOf = (l?: Lesson): LessonDraft => ({ title: l?.title ?? "", description: l?.description ?? "", body: l?.body ?? "" });
/** What was written and not saved, by lesson: a tab that went to the back, or was closed, has it again. */
const kept = new Map<string, Writing>();
let count = 0;
const begun = (l?: Lesson): Writing => ({ key: ++count, first: draftOf(l), now: draftOf(l) });

/** One lesson, in a tab of its own. `lessonId` is empty for one that was never saved. */
export function LessonTab({ lessonId }: { lessonId: string }) {
  const { list, error, shared } = useLessons(), lesson = list?.find((l) => l.id === lessonId), gone = !!list && !!lessonId && !lesson;
  const state = useAppState(), { wingmate } = state, [writing, setWriting] = useState<Writing | undefined>(() => kept.get(lessonId) ?? (lessonId ? undefined : begun()));
  const write = (w: Writing) => { if (isChanged(w)) kept.set(lessonId, w); else kept.delete(lessonId); setWriting(w); };
  // The file may have come only now, or been changed outside of the app. What is being written stays.
  useEffect(() => { if (lesson && (!writing || (!isChanged(writing) && !same(writing.first, draftOf(lesson))))) setWriting(begun(lesson)); }, [lesson]);
  useEffect(() => {
    if (!gone) return;
    kept.delete(lessonId);
    // Gone elsewhere while it was being written in: that goes on, as a new one.
    if (writing && isChanged(writing) && !erased.has(lessonId) && !kept.has("")) { kept.set("", writing); swap(`lesson:${lessonId}`, { lessonId: "" }); } else close(`lesson:${lessonId}`);
  }, [gone, lessonId]);
  if (error && !writing) return <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground"><CloudOff size={18} />{error}<Button kind="quiet" small onClick={() => void readLessons()}>Try again</Button></div>;
  if (!writing || gone) return null;
  const api = window.api.mac!.lessons, had = list;
  const save = async (draft: LessonDraft) => {
    const all = await api.save({ ...draft, ...(lessonId && { id: lessonId, was: writing.first }) });
    setLessons(all); kept.delete(lessonId);
    const made = !lessonId && all.find((l) => !had?.some((o) => o.id === l.id));
    if (made) swap("lesson:", { lessonId: made.id });
  };
  return (
    <Suspense>
      <Editor key={writing.key} of={writing} fresh={!lessonId} changed={isChanged(writing)} onChange={write} onSave={save} onStart={wingmate && lesson?.steps ? () => void attempt(api.start(lessonId)) : undefined} onShare={lesson && (() => shareLesson(lessonId, state))} onStopSharing={lesson && shared?.includes(lessonId) ? () => askLesson({ what: "unshare", lesson }) : undefined} onRemove={lesson && (() => askLesson({ what: "remove", lesson }))} />
    </Suspense>
  );
}
