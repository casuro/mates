import { lessonPicture } from "@/components/share-card/share-card";
import { lessonSteps } from "@/lib/lesson-steps";
import { sharedLesson } from "@/lib/shared-lesson";

// The picture a link to a shared lesson shows in a chat.
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  return await lessonPicture(async () => {
    const lesson = await sharedLesson(token);
    return lesson && { title: lesson.title, steps: lessonSteps(lesson.body).length };
  });
}
