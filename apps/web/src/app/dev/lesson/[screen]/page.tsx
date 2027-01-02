import { notFound } from "next/navigation";
import { LessonGone, SharedLessonPage } from "@/components/lessons/shared-lesson-page";
import { lessonSteps } from "@/lib/lesson-steps";
import { openInMates } from "@/lib/lesson-links";

// A shared lesson's page with a stand-in lesson: /dev/lesson/shared and
// /dev/lesson/gone. In development only.
const BODY = `1. Open the Notes app

   It is done when a window of the Notes app is in front.
2. Make a new note
3. Type a title for your list, then press **Return**
4. Turn on a checklist and add two things to it`;

export default async function LessonDevPage({ params }: { params: Promise<{ screen: string }> }) {
  if (process.env.NODE_ENV !== "development") notFound();
  const { screen } = await params;
  if (screen === "gone") return <LessonGone />;
  if (screen !== "shared") notFound();
  return (
    <SharedLessonPage
      title="Make a checklist in Notes"
      description="Your first list with boxes to tick."
      steps={lessonSteps(BODY)}
      open={openInMates("https://mates.acme.com/lesson/stand-in")}
    />
  );
}
