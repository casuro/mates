import { LessonPage } from "@/components/lessons/lesson-page";

/** One of the person's lessons. `new` is one that was never saved. */
export default async function Lesson({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return <LessonPage lessonKey={key === "new" ? null : key} />;
}
