"use client";

import * as React from "react";
import { Warning } from "@phosphor-icons/react/ssr";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings/kit";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

// Deleting the organization. Only owners may; the query says whether this
// person is one.
export function OrgActionsSection({
  orgId,
  orgName,
}: {
  orgId: Id<"organizations"> | null;
  orgName?: string;
}) {
  const removeOrganization = useMutation(api.core.organizations.main.removeOrganization);
  const canDelete = useQuery(
    api.core.organizations.main.canDeleteOrganization,
    orgId ? { id: orgId } : "skip"
  );
  const [isDeleting, setIsDeleting] = React.useState(false);

  const handleDeleteOrganization = async () => {
    if (!orgId) {
      toast.error("Organization not found");
      return;
    }

    setIsDeleting(true);
    try {
      await removeOrganization({ id: orgId });
      toast.success("Organization deleted successfully");
      // Every landing in the app is Mates.
      window.location.href = "/";
    } catch (error) {
      const errorMessage = (error instanceof Error && error.message) || "Failed to delete organization";
      toast.error(errorMessage);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <SettingsSection label="Danger zone">
      <SettingsCard>
        <SettingsRow
          title="Delete organization"
          description={
            canDelete
              ? "Removes the organization, its memberships and everything in it. This cannot be undone."
              : "Only an owner can delete the organization."
          }
        >
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-8 rounded-lg border-red-200 dark:border-red-900/60 px-3 text-[13px] font-medium text-red-600 dark:text-red-400 shadow-none hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-300"
                disabled={!canDelete || isDeleting}
              >
                {isDeleting ? "Deleting..." : "Delete"}
              </Button>
            </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                <Warning className="h-5 w-5 text-destructive" />
                Delete Organization
              </AlertDialogTitle>
              <AlertDialogDescription>
                Are you sure you want to delete{" "}
                <strong>&ldquo;{orgName}&rdquo;</strong>?
                This action cannot be undone and will:
                <ul className="list-disc list-inside mt-2 space-y-1">
                  <li>Permanently delete the organization</li>
                  <li>Remove all memberships</li>
                  <li>Delete all associated data</li>
                </ul>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDeleting}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={handleDeleteOrganization}
                disabled={isDeleting}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {isDeleting ? "Deleting..." : "Delete Organization"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
          </AlertDialog>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
