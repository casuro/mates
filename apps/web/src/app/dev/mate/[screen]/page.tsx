import { notFound } from "next/navigation";
import { MateGone, SharedMatePage } from "@/components/mates/shared-mate-page";
import { markOf, readMateFile } from "@/lib/mate-file";
import { FILE, OWN, OWN_FILE } from "./file";
import { MatePreview } from "./preview";
import { SCREENS, type Screen } from "./screens";

// Sharing a mate by link with a stand-in mate: /dev/mate/shared, /dev/mate/gone,
// and the screens of ./preview. In development only.
export default async function MateDevPage({ params }: { params: Promise<{ screen: string }> }) {
  if (process.env.NODE_ENV !== "development") notFound();
  const { screen } = await params;
  if (screen === "shared-own") return <SharedMatePage mate={readMateFile(OWN_FILE)} picture={OWN.standing} seen={await markOf(OWN_FILE)} token="stand-in" />;
  if (screen === "gone") return <MateGone />;
  if (screen === "shared") return <SharedMatePage mate={readMateFile(FILE)} picture={null} seen={await markOf(FILE)} token="stand-in" />;
  if (!(SCREENS as readonly string[]).includes(screen)) notFound();
  return <MatePreview screen={screen as Screen} />;
}
