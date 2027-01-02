import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SharedLessonPage } from "@/components/lessons/shared-lesson-page";
import { lessonLine, shareMetadata } from "@/components/share-card/share-card";
import { lessonSteps } from "@/lib/lesson-steps";
import { openInMates } from "@/lib/lesson-links";
import { markOf } from "@/lib/mate-file";
import { sharedLesson } from "@/lib/shared-lesson";
import { siteUrl } from "@/lib/site";

// A lesson somebody shared by link (convex/lessons/shared.ts). Asked anew each
// time, so that one no longer shared is gone at once.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }> };
const lessonOf = cache(sharedLesson);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const lesson = await lessonOf(token), steps = lesson ? lessonSteps(lesson.body).length : 0;
  const said = lesson && shareMetadata({ kind: "lesson", token, title: lesson.title, description: lessonLine(lesson.description, steps), mark: await markOf(`${lesson.title} ${steps}`) });
  return { ...said, referrer: "no-referrer", robots: { index: false, follow: false } };
}

export default async function SharedLesson({ params }: Props) {
  const { token } = await params;
  const lesson = await lessonOf(token);
  if (!lesson) notFound();
  return <SharedLessonPage title={lesson.title} description={lesson.description} steps={lessonSteps(lesson.body)} open={openInMates(`${siteUrl()}/lesson/${token}`)} />;
}
