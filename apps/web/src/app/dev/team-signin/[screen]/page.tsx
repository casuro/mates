import { notFound } from "next/navigation";
import { TeamSignInPreview } from "./preview";

// The screens of an own server's team sign-in with stand-in data, to look at
// while they are made: /dev/team-signin/<screen>. In development only.
export default async function TeamSignInDevPage({ params }: { params: Promise<{ screen: string }> }) {
  if (process.env.NODE_ENV !== "development") notFound();
  return <TeamSignInPreview screen={(await params).screen} />;
}
