import { matePicture } from "@/components/share-card/share-card";
import { sharedMate } from "@/lib/shared-mate";

// The picture a link to a shared mate shows in a chat.
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  return await matePicture(() => sharedMate(token));
}
