"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { thisServer } from "@/components/team/addresses";
import { Joined } from "@/components/team/iphone-app";

// Where an invitation ends once it is taken up (joinedPath), signed in.
export default function JoinedPage() {
  const router = useRouter();
  return <Joined address={thisServer()} onDone={useCallback(() => router.replace("/"), [router])} />;
}
