import { useCallback, useState } from "react";
import { Alert } from "react-native";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api, type Doc } from "@/lib/convex";
import { useAccount } from "@/lib/session";

// Which models the organization allows, and the switch for it. The server
// lets only admins change one (ai/models.ts setEnabled); asking first only
// stops offering it to the rest.

export type Model = Doc<"aiModels">;

/** The server's own reason when it gave one. */
export function refusal(error: unknown, fallback: string): string {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}

export function useModelAccess() {
  const organizationId = useAccount()._id;
  const access = useQuery(api.ai.models.access, { organizationId });
  const isAdmin = useQuery(api.core.auth.index.isOrgAdmin, { organizationId }) === true;
  const setEnabled = useMutation(api.ai.models.setEnabled);
  // What was just asked for, until the server has it or refuses it.
  const [asked, setAsked] = useState<Record<string, boolean>>({});

  const toggle = useCallback(
    async (modelId: string, enabled: boolean) => {
      setAsked((was) => ({ ...was, [modelId]: enabled }));
      try {
        await setEnabled({ organizationId, modelId, enabled });
      } catch (error) {
        Alert.alert("Model not changed", refusal(error, "Check your connection and try again."));
      } finally {
        setAsked(({ [modelId]: _, ...rest }) => rest);
      }
    },
    [organizationId, setEnabled],
  );

  return { access, asked, isAdmin, toggle };
}
