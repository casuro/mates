import { sharedLesson } from "@/lib/shared-lesson";

// The lesson behind a link, for the Mac app, which opens it before anybody
// signs in. The page for a browser is /lesson/<token>.
export const dynamic = "force-dynamic";

const headers = { "cache-control": "no-store" };

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const lesson = await sharedLesson((await params).token).catch(() => undefined);
  if (lesson === undefined) return Response.json({ error: "unavailable" }, { status: 503, headers });
  if (!lesson) return Response.json({ error: "gone" }, { status: 404, headers });
  const { title, description, body } = lesson;
  return Response.json({ title, description, body }, { headers });
}
