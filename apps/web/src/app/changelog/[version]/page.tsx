import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { noteBySlug, releaseNotes, versionSlug } from "@/lib/mac-release-notes";
import { changelogMetadata } from "../metadata";
import { ReleaseEntry } from "../release-entry";

type Props = { params: Promise<{ version: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => releaseNotes.map((n) => ({ version: versionSlug(n.version) }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const note = noteBySlug((await params).version);
  return note ? changelogMetadata({ title: `${note.title} - Mates for Mac ${note.version}`, description: note.text, url: note.url }) : {};
}

export default async function ReleasePage({ params }: Props) {
  const note = noteBySlug((await params).version);
  if (!note) notFound();
  return (
    <>
      <div className="mt-10"><ReleaseEntry note={note} own /></div>
      <Link href="/changelog" className="mt-10 inline-block text-[14px] text-casuro-dark/75 underline underline-offset-4 hover:text-casuro-dark">
        All versions
      </Link>
    </>
  );
}
