import Image from "next/image";
import Link from "next/link";
import { SECTION_LABEL } from "@/components/brand/page-type";
import { picturePath, versionSlug, type ReleaseNote } from "@/lib/mac-release-notes";

/** One version. `own`: on its own page, where its title is the page's heading. */
export function ReleaseEntry({ note, own }: { note: ReleaseNote; own?: boolean }) {
  const picture = picturePath(note);
  const Title = own ? "h1" : "h2";
  return (
    <article>
      <p className={SECTION_LABEL}>{note.version}</p>
      <Title className="mt-2 text-[22px] leading-7 font-medium text-balance text-casuro-dark">
        {own ? note.title : (
          <Link href={`/changelog/${versionSlug(note.version)}`} className="underline-offset-4 hover:underline">
            {note.title}
          </Link>
        )}
      </Title>
      {note.text && <p className="mt-2 text-[15px] leading-6 text-pretty text-casuro-dark/75">{note.text}</p>}
      {picture && (
        <Image
          src={picture}
          alt=""
          width={1600}
          height={900}
          sizes="(max-width: 688px) 100vw, 640px"
          priority={own}
          className="mt-5 h-auto w-full rounded-xl border border-casuro-dark/12"
        />
      )}
    </article>
  );
}
