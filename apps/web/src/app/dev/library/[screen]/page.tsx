import { notFound } from "next/navigation";
import { LibraryPreview } from "./preview";

// The Library with stand-in data, to look at while it is made:
// /dev/library/list, lesson, markdown (one with a table) and new. In development only.
export default async function LibraryDevPage({ params }: { params: Promise<{ screen: string }> }) {
  if (process.env.NODE_ENV !== "development") notFound();
  const { screen } = await params;
  if (!["list", "lesson", "markdown", "new"].includes(screen)) notFound();
  return <LibraryPreview screen={screen as "list" | "lesson" | "markdown" | "new"} />;
}
