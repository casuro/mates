import { NewPasswordPage } from "@/components/team/link-pages";

// A link an admin made for somebody who forgot their password (convex/team/people.ts).
export const metadata = { referrer: "no-referrer" as const };

export default async function NewPassword({ params }: { params: Promise<{ token: string }> }) {
  return <NewPasswordPage token={(await params).token} />;
}
