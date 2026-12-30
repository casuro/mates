import { notFound } from "next/navigation";
import { releaseNotes } from "@/lib/mac-release-notes";
import { SHARE_SIZE, sharePicture } from "./share-picture";

export const size = SHARE_SIZE;
export const contentType = "image/png";
export const alt = "What's new in Mates for Mac";

export default function Image() {
  if (!releaseNotes.length) notFound();
  return sharePicture(releaseNotes[0], "What's new in Mates for Mac");
}
