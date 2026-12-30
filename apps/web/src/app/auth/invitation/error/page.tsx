import Link from "next/link";
import { AuthFrame, AuthLine, GO } from "@/components/auth/auth-frame";
import { Button } from "@/components/ui/button";

export default async function InvitationError({
  searchParams,
}: {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const reason =
    typeof params?.reason === "string" ? params?.reason : "unknown";
  const message =
    reason === "invalid_token"
      ? "The link is not right. Ask for a new one."
      : reason === "accept_failed"
        ? "It may have been used already, or be for another email. Ask for a new one."
        : reason === "no_convex_token"
          ? "We could not check who you are. Open the link again."
          : "Something went wrong. Open the link again.";

  return (
    <AuthFrame title="This invitation did not work">
      <AuthLine>{message}</AuthLine>
      <Button asChild variant="casuroDark" className={`${GO} mt-5`}>
        <Link href="/">Go home</Link>
      </Button>
    </AuthFrame>
  );
}
