import { notFound } from "next/navigation";
import { noteBySlug, releaseNotes, versionSlug } from "@/lib/mac-release-notes";
import { SHARE_SIZE, sharePicture } from "../share-picture";

export const size = SHARE_SIZE;
export const contentType = "image/png";
export const alt = "What's new in Mates for Mac";
// Drawn when the site is built, like the page: at run time public/ is not among the server's files.
export const dynamicParams = false;
export const generateStaticParams = () => releaseNotes.map((n) => ({ version: versionSlug(n.version) }));

export default async function Image({ params }: { params: Promise<{ version: string }> }) {
  const note = noteBySlug((await params).version);
  if (!note) notFound();
  return sharePicture(note, `Mates for Mac ${note.version}`);
}
