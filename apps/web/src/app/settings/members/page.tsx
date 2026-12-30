"use client";

import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { SettingsPage } from "@/components/settings/kit";
import { MembersPanel } from "@/components/team/members-panel";
import { usePeople } from "@/components/team/use-people";

// Settings > Members: who is on this server, their roles, and invitations.
export default function MembersSettingsPage() {
  const { loading, people, linkOf, invite, error, setRole, copyPasswordLink, remove } = usePeople();
  const face = useQuery(api.team.server.face);
  return (
    <SettingsPage title="Members">
      {!loading && (
        <MembersPanel
          people={people}
          linkOf={linkOf}
          passwords={face?.way !== "provider"}
          onInvite={invite}
          error={error}
          onRole={({ id }, role) => setRole(id, role)}
          onPasswordLink={({ id }) => copyPasswordLink(id)}
          onRemove={({ id }) => remove(id)}
        />
      )}
    </SettingsPage>
  );
}
