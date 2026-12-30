"use client";

import { useParams } from "next/navigation";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useAccount } from "@/components/account-provider";
import { ProjectBoard } from "@/components/projects/project-board";

// One project's board, open.

export default function Page() {
  const { accountId } = useAccount();
  const { projectId } = useParams<{ projectId: string }>();
  if (!accountId) return null;
  // Keyed: another project starts with no search and no open card.
  return <ProjectBoard key={projectId} organizationId={accountId as Id<"organizations">} projectId={projectId} />;
}
