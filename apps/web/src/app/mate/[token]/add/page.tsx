import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AddMate } from "@/components/mates/add-mate";
import { sharedMate } from "@/lib/shared-mate";

// Where a shared mate's Add leads: behind the sign-in, which comes back here.
// Without the mark of the text they looked at, they have yet to look.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false, follow: false } };

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ seen?: string | string[] }> };

export default async function AddSharedMate({ params, searchParams }: Props) {
  const [{ token }, { seen }] = await Promise.all([params, searchParams]);
  const shared = await sharedMate(token);
  if (!shared) notFound();
  if (typeof seen !== "string" || !/^[0-9a-f]{64}$/.test(seen)) redirect(`/mate/${token}`);
  return <AddMate token={token} seen={seen} name={shared.mate.name} shape={shared.mate.face} picture={shared.picture} />;
}
