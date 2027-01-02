"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { AuthFrame, GO } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";
import { LessonEditor } from "./lesson-editor";
import { begun, follow, isChanged, newest, newLessonKey, saved, writeOrCopy, type LessonText, type Open, type Writing } from "./writing";

/** What was written and not saved, by lesson ("" is the new one): a page that was left has it again, until the tab is loaded anew. */
const kept = new Map<string, Writing>();

/** One lesson of the signed-in person. `lessonKey` is null for one that was never saved. */
export function LessonPage({ lessonKey }: { lessonKey: string | null }) {
  const path = usePathname();
  const [was, setOpen] = useState<Open>({ key: lessonKey, path, turn: 0 });
  const open = follow(was, path);
  if (open !== was) setOpen(open);
  return (
    <OneLesson
      key={open.turn}
      lessonKey={open.key}
      onMove={(key) => {
        setOpen({ ...open, key });
        // Not the router, which would begin the page anew under the person's hands.
        window.history.replaceState(null, "", `${path.slice(0, path.lastIndexOf("/") + 1)}${key}`);
      }}
    />
  );
}

/** `onMove`: what is written here is now the lesson with that key. */
function OneLesson({ lessonKey, onMove }: { lessonKey: string | null; onMove: (key: string) => void }) {
  const router = useRouter();
  const lesson = useQuery(api.lessons.lessons.get, lessonKey ? { key: lessonKey } : "skip");
  const save = useMutation(api.lessons.lessons.save);
  const remove = useMutation(api.lessons.lessons.remove);
  const share = useMutation(api.lessons.shared.share);
  const stop = useMutation(api.lessons.shared.stop);
  const own = lessonKey ?? "";
  const [writing, setWriting] = useState<Writing | undefined>(() => kept.get(own) ?? (lessonKey ? undefined : begun()));
  const [removing, setRemoving] = useState(false);
  const here = useRef(true);

  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  useEffect(() => {
    if (writing && isChanged(writing)) kept.set(own, writing);
    else kept.delete(own);
  }, [own, writing]);
  // It came only now, or was changed elsewhere, on the Mac say. What is being written stays.
  if (lesson) {
    const shown = writing ? newest(writing, lesson) : begun(lesson);
    if (shown !== writing) setWriting(shown);
  }

  // Deleted elsewhere while it is written here: the words stay, and are saved as another lesson.
  if (lesson === null && !(writing && isChanged(writing) && !removing)) {
    if (removing) return null; // on the way to the Library
    return (
      <AuthFrame title="This lesson is not here">
        <Button asChild variant="casuroDark" className={GO}>
          <Link href="/library">Library</Link>
        </Button>
      </AuthFrame>
    );
  }
  if (!writing) return null;

  const write = async <T extends object>(text: LessonText, how: Parameters<typeof writeOrCopy<T>>[0]["write"]) => {
    const made = await writeOrCopy({ key: lessonKey ?? newLessonKey(), base: writing.base, first: writing.first, text, write: how, save });
    const left = kept.get(own);
    if (made.key !== own) kept.delete(own);
    if (here.current) {
      if (made.key !== own) onMove(made.key);
    } else if (left) {
      // The person went on to another page meanwhile.
      const now = saved(left, text, made.updatedAt);
      if (isChanged(now)) kept.set(made.key, now);
      else kept.delete(made.key);
    }
    if (!made.done) toast("This lesson was changed somewhere else. Your version is now a lesson of its own.");
    return made;
  };
  return (
    <LessonEditor
      lessonKey={lessonKey}
      writing={writing}
      onChange={(change) => setWriting((was) => was && change(was))}
      onSave={async (text) => (await write(text, save)).updatedAt}
      onShare={
        lessonKey
          ? async (text) => {
              const { done, updatedAt } = await write(text, share);
              return { link: done && `${window.location.origin}/lesson/${done.token}`, updatedAt };
            }
          : undefined
      }
      onStopSharing={lessonKey && lesson?.token ? async () => void (await stop({ key: lessonKey })) : undefined}
      onRemove={
        lessonKey
          ? async () => {
              setRemoving(true);
              try {
                await remove({ key: lessonKey });
              } catch (e) {
                setRemoving(false);
                throw e;
              }
              kept.delete(lessonKey);
              router.push("/library");
            }
          : undefined
      }
    />
  );
}
