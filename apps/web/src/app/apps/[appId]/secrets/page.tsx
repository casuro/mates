import { redirect } from "next/navigation";

// This page became a panel over the app's builder (components/apps/app-panels.tsx);
// its old address opens the builder with the panel showing.
export default async function Page({ params }: { params: Promise<{ appId: string }> }) {
  const { appId } = await params;
  redirect(`/apps/${appId}?panel=publish&tab=secrets`);
}
