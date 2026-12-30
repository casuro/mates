import { JoinPage } from "@/components/team/link-pages";

// An invitation to this server (convex/team/people.ts).
export const metadata = { referrer: "no-referrer" as const };

export default async function Join({ params }: { params: Promise<{ token: string }> }) {
  return <JoinPage token={(await params).token} />;
}
