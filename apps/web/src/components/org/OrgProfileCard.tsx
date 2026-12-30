"use client";

import * as React from "react";
import { Buildings } from "@phosphor-icons/react/ssr";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { toast } from "sonner";
import { Id } from "../../../convex/_generated/dataModel";
import { OWN_SERVER } from "@/lib/edition-settings";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings/kit";
import { PRODUCT_NAME } from "@/lib/site";

// What this page calls the organization: on an own server, the server.
const CALLED = OWN_SERVER ? "Server" : "Organization";

type OrgProfileCardProps = {
  org?: {
    _id?: string;
    name?: string;
    imageUrl?: string;
    slug?: string;
  } | null;
  showActions?: boolean;
};

// The organization's logo and name, as rows on Settings > Organization.
export function OrgProfileCard({ org, showActions }: OrgProfileCardProps) {
  // State is initialized from props on mount. The parent remounts this
  // component (via a `key` tied to the org id) once the org loads, so there's
  // no need to sync back from props in an effect.
  const [name, setName] = React.useState<string>(org?.name || "");
  const [slug, setSlug] = React.useState<string>(org?.slug || "");
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(
    org?.imageUrl || null
  );
  const [isUploading, setIsUploading] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);

  // Convex mutations
  const generateUploadUrl = useMutation(api.core.storage.index.generateUploadUrl);
  const getStorageUrl = useMutation(api.core.storage.index.getStorageUrl);
  const storeFileMetadata = useMutation(api.core.storage.index.storeFileMetadata);
  const updateOrganization = useMutation(api.core.organizations.main.updateOrganization);

  function toSlug(value: string) {
    return value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  const handleImageUpload = async (file: File) => {
    if (!org?._id) {
      toast.error(`${CALLED} not found`);
      return;
    }

    setIsUploading(true);
    try {
      // Generate upload URL
      const { uploadUrl } = await generateUploadUrl({
        fileName: file.name,
        fileType: file.type,
      });

      // Upload file to Convex storage
      const response = await fetch(uploadUrl, {
        method: "POST",
        body: file,
      });

      if (!response.ok) {
        throw new Error("Failed to upload image");
      }

      const { storageId } = await response.json();

      // Store file metadata
      await storeFileMetadata({
        storageId,
        fileName: file.name,
        fileType: file.type,
      });

      // Get the public URL for the uploaded image
      const imageUrl = await getStorageUrl({ storageId });

      // Update organization with new image URL
      await updateOrganization({
        id: org._id as Id<"organizations">,
        imageUrl,
      });

      // Update preview
      setPreviewUrl(imageUrl);
      toast.success(`${CALLED} image updated successfully`);
    } catch {
      toast.error("Failed to upload image");
    } finally {
      setIsUploading(false);
    }
  };

  const handleSaveChanges = async () => {
    if (!org?._id || !name.trim()) {
      toast.error(`${CALLED} name is required`);
      return;
    }

    setIsSaving(true);
    try {
      await updateOrganization({
        id: org._id as Id<"organizations">,
        name: name.trim(),
        slug: slug.trim() || undefined,
      });
      toast.success(`${CALLED} updated successfully`);
    } catch {
      toast.error(`Failed to update ${CALLED.toLowerCase()}`);
    } finally {
      setIsSaving(false);
    }
  };

  const dirty = name.trim() !== (org?.name ?? "") || (slug.trim() || "") !== (org?.slug ?? "");

  return (
    <SettingsSection label="Profile">
      <SettingsCard>
        <SettingsRow title="Logo" description={OWN_SERVER ? undefined : "Shown in the sidebar and on invites."}>
          <span className="flex size-10 items-center justify-center overflow-hidden rounded-lg bg-casuro-muted">
            {previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- the organization's own uploaded logo
              <img src={previewUrl} alt="" className="size-full object-cover" />
            ) : (
              <Buildings className="size-5 text-casuro-dark/30" />
            )}
          </span>
          {showActions && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-lg px-3 text-[13px] font-medium shadow-none"
              disabled={isUploading}
              onClick={() => document.getElementById("org-image-input")?.click()}
            >
              {isUploading ? "Uploading..." : previewUrl ? "Replace" : "Upload"}
            </Button>
          )}
          <input
            id="org-image-input"
            type="file"
            accept="image/*"
            className="hidden"
            disabled={isUploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImageUpload(file);
            }}
          />
        </SettingsRow>

        <SettingsRow title="Name" description={OWN_SERVER ? undefined : `What your organization is called across ${PRODUCT_NAME}.`}>
          <Input
            id="org-name"
            aria-label={`${CALLED} name`}
            placeholder={`${CALLED} name`}
            maxLength={OWN_SERVER ? 40 : undefined}
            value={name}
            disabled={!showActions}
            onChange={(e) => {
              setName(e.target.value);
              if (!slug) setSlug(toSlug(e.target.value));
            }}
            className="h-8 w-56 rounded-lg text-[13px] shadow-none"
          />
        </SettingsRow>

      </SettingsCard>
      {showActions && dirty && (
        <div className="mt-3 flex justify-end">
          <Button
            variant="casuroDark"
            size="sm"
            disabled={isSaving || !name.trim() || !org?._id}
            onClick={handleSaveChanges}
            className="h-8 rounded-lg px-3.5 text-[13px] font-medium"
          >
            {isSaving ? "Saving..." : "Save changes"}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}
