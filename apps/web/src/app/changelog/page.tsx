import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PAGE_TITLE } from "@/components/brand/page-type";
import { releaseNotes } from "@/lib/mac-release-notes";
import { SITE_URL } from "@/lib/site";
import { cn } from "@/lib/utils";
import { changelogMetadata } from "./metadata";
import { ReleaseEntry } from "./release-entry";

export const metadata: Metadata = changelogMetadata({
  title: "What's new in Mates for Mac",
  description: releaseNotes[0]?.title ?? "",
  url: `${SITE_URL}/changelog`,
});

export default function ChangelogPage() {
  if (!releaseNotes.length) notFound();
  return (
    <>
      <h1 className={cn(PAGE_TITLE, "mt-10 text-left")}>What&apos;s new</h1>
      <div className="mt-8 space-y-10 [&>*+*]:border-t [&>*+*]:border-casuro-dark/12 [&>*+*]:pt-10">
        {releaseNotes.map((note) => <ReleaseEntry key={note.version} note={note} />)}
      </div>
    </>
  );
}
