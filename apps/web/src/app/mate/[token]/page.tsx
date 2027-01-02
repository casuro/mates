import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SharedMatePage } from "@/components/mates/shared-mate-page";
import { shareMetadata } from "@/components/share-card/share-card";
import { sharedMate } from "@/lib/shared-mate";

// A mate somebody shared by link (convex/mates/links.ts). Asked anew each
// time, so that one no longer shared is gone at once.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }> };
const mateOf = cache(sharedMate);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const shared = await mateOf(token);
  const said = shared && shareMetadata({ kind: "mate", token, title: shared.mate.name, description: shared.mate.description, mark: shared.seen });
  return { ...said, referrer: "no-referrer", robots: { index: false, follow: false } };
}

export default async function SharedMate({ params }: Props) {
  const { token } = await params;
  const shared = await mateOf(token);
  if (!shared) notFound();
  return <SharedMatePage {...shared} token={token} />;
}
