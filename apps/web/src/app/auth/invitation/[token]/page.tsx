import { redirect } from "next/navigation";

export default async function InvitationPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  // Simply redirect to the route handler which will process everything
  redirect(`/api/auth/invitation/${token}`);
}
