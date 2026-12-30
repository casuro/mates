"use client";

import * as React from "react";
import { Buildings, PencilSimple, Plus } from "@phosphor-icons/react/ssr";
import { useUser } from "@clerk/nextjs";
import { useQuery, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../../convex/_generated/api";
import { setCurrentOrgIdCookie } from "@/lib/org-cookie";
import { useAccount } from "@/components/account-provider";
import { useRouter } from "next/navigation";
import { Id } from "../../../convex/_generated/dataModel";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { OWN_SERVER } from "@/lib/edition-settings";

export function TeamSwitcher() {
  const { isMobile } = useSidebar();
  const { user, isLoaded: userLoaded } = useUser();
  const router = useRouter();
  const [dropdownOpen, setDropdownOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [showCreate, setShowCreate] = React.useState(false);
  const [orgName, setOrgName] = React.useState("");
  const [orgSlug, setOrgSlug] = React.useState("");
  const [slugManuallyEdited, setSlugManuallyEdited] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const logoInputRef = React.useRef<HTMLInputElement>(null);
  const userDoc = useQuery(
    api.core.users.index.getUser,
    user ? { clerkId: user.id } : "skip",
  );
  const listOrgs = useQuery(
    api.core.organizations.index.listForUser,
    userDoc?._id ? { userId: userDoc._id } : "skip",
  );
  const createOrg = useMutation(api.core.organizations.main.createOrganization);
  const genUploadUrl = useMutation(api.core.storage.main.generateUploadUrl);
  const storeFileMetadata = useMutation(api.core.storage.main.storeFileMetadata);
  const getStorageUrl = useMutation(api.core.storage.main.getStorageUrl);
  const { accountId } = useAccount();
  const currentOrg = useQuery(
    api.core.organizations.main.getOrganizationById,
    accountId ? { id: accountId } : "skip",
  );

  const isLoaded = !!user && userLoaded && listOrgs !== undefined;
  const memberships = React.useMemo(
    () => (Array.isArray(listOrgs) ? listOrgs : []).filter((org) => org !== null),
    [listOrgs],
  );

  // Check if user is super admin
  const userEmail = user?.primaryEmailAddress?.emailAddress?.toLowerCase();
  const isSuperAdmin =
    !!userEmail &&
    (process.env.NEXT_PUBLIC_SUPER_ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.length > 0)
      .includes(userEmail);
  // An own server is one organization.
  const mayCreate = isSuperAdmin && !OWN_SERVER;

  // Show loading state
  if (!isLoaded || !user) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            size="lg"
            className="animate-pulse bg-sidebar-accent/10"
          >
            <div className="bg-casuro-muted mx-auto aspect-square size-7 rounded-md" />
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">Loading...</span>
            </div>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  function toSlug(name: string) {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "") // Remove special chars except spaces and hyphens
      .replace(/\s+/g, "-") // Replace spaces with hyphens
      .replace(/-+/g, "-") // Replace multiple hyphens with single hyphen
      .replace(/^-|-$/g, ""); // Remove leading/trailing hyphens
  }

  const handleCreateOrganization = async () => {
    try {
      if (!user || !userDoc?._id) return;
      setCreating(true);
      setCreateError(null);
      const name = orgName.trim();
      if (!name) return;
      const slug = orgSlug.trim() || toSlug(name);
      let imageUrl: string | undefined = undefined;
      if (file) {
        try {
          const { uploadUrl } = await genUploadUrl({
            fileName: file.name,
            fileType: file.type || "application/octet-stream",
          });
          const uploadRes = await fetch(uploadUrl, {
            method: "POST",
            headers: {
              "Content-Type": file.type || "application/octet-stream",
            },
            body: file,
          });
          const { storageId } = await uploadRes.json();
          // Recorded as the uploader's, which is what lets them read it back.
          await storeFileMetadata({
            storageId,
            fileName: file.name,
            fileType: file.type || "application/octet-stream",
          });
          const url = (await getStorageUrl({ storageId })) as string;
          imageUrl = url;
        } catch {
          // Non-fatal: proceed without image
        }
      }
      let orgId: Id<"organizations">;
      try {
        orgId = await createOrg({ name, slug, imageUrl });
      } catch (error) {
        setCreateError(createErrorMessage(error));
        return;
      }
      setCurrentOrgIdCookie(orgId);
      setShowCreate(false);
      setOrgName("");
      setOrgSlug("");
      setSlugManuallyEdited(false);
      setFile(null);
      setPreviewUrl(null);
      setDropdownOpen(false);
      router.push("/");
    } finally {
      setCreating(false);
    }
  };

  const handleOrganizationClick = (orgId: string) => {
    setCurrentOrgIdCookie(orgId);
    setDropdownOpen(false);
    // Every account lands on Mates.
    router.push("/");
  };

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu open={dropdownOpen} onOpenChange={setDropdownOpen}>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                title={currentOrg?.name}
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground md:h-8 md:p-0"
              >
                <div className="bg-casuro-muted text-casuro-dark mx-auto flex aspect-square size-7 items-center justify-center rounded-md overflow-hidden shrink-0">
                  {accountId && currentOrg?.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={currentOrg.imageUrl}
                      alt={currentOrg.name || "Organization"}
                      className="size-full object-cover"
                    />
                  ) : (
                    <Buildings className="size-4" />
                  )}
                </div>
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
              align="start"
              side={isMobile ? "bottom" : "right"}
              sideOffset={4}
            >
              {/* The list is what the user has: their organizations. Adding
                  one is a separate action below the list. */}
              <DropdownMenuLabel className="text-muted-foreground text-xs">
                {OWN_SERVER ? "Server" : "Accounts"}
              </DropdownMenuLabel>

              {memberships.map((org) => (
                <DropdownMenuItem
                  key={org._id}
                  onClick={() => {
                    if (accountId === org._id) {
                      setDropdownOpen(false);
                    } else {
                      handleOrganizationClick(org._id);
                    }
                  }}
                  className="gap-2 p-2"
                >
                  <div className="flex size-6 items-center justify-center rounded-md border">
                    <Buildings className="size-3.5" />
                  </div>
                  <span className="flex-1">{org.name}</span>
                </DropdownMenuItem>
              ))}

              {/* Show message for super admin with no organizations */}
              {mayCreate && memberships.length === 0 && (
                <div className="px-2 py-3">
                  <p className="text-xs text-muted-foreground mb-2">
                    No organizations yet. Create one to get started.
                  </p>
                </div>
              )}

              {mayCreate && <DropdownMenuSeparator />}

              {/* Create Organization option - only for super admins */}
              {mayCreate && (
                <DropdownMenuItem
                  onClick={() => setShowCreate(true)}
                  className="gap-2 p-2"
                >
                  <div className="flex size-6 items-center justify-center rounded-md border border-dashed">
                    <Plus className="size-3.5" />
                  </div>
                  <span className="flex-1">
                    {creating ? "Creating..." : "Create Organization"}
                  </span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
      <Dialog
        open={showCreate}
        onOpenChange={(open) => {
          setShowCreate(open);
          if (!open) setCreateError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create organization</DialogTitle>
          </DialogHeader>
          <div className="flex items-center gap-4 py-4">
            {/* Logo with edit button */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => logoInputRef.current?.click()}
                className="size-20 rounded-xl bg-casuro-muted overflow-hidden flex items-center justify-center cursor-pointer"
              >
                {previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewUrl}
                    alt="Logo preview"
                    className="size-full object-cover"
                  />
                ) : (
                  <Buildings className="size-7 text-casuro-dark/30" />
                )}
              </button>
              <button
                type="button"
                onClick={() => logoInputRef.current?.click()}
                aria-label="Upload logo"
                className="absolute -right-1.5 -bottom-1.5 flex size-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:text-foreground cursor-pointer"
              >
                <PencilSimple className="size-3" />
              </button>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setFile(f);
                  setPreviewUrl(f ? URL.createObjectURL(f) : null);
                }}
              />
            </div>

            {/* Name + slug */}
            <div className="flex-1 min-w-0">
              <input
                id="org-name"
                placeholder="Organization name"
                autoFocus
                value={orgName}
                onChange={(e) => {
                  setOrgName(e.target.value);
                  // Auto-generate slug if user hasn't manually edited it
                  if (!slugManuallyEdited) {
                    setOrgSlug(toSlug(e.target.value));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && orgName.trim() && !creating) {
                    handleCreateOrganization();
                  }
                }}
                className="w-full bg-transparent text-lg font-semibold tracking-tight outline-none placeholder:font-normal placeholder:text-muted-foreground/50"
              />
              <div className="mt-1.5 flex">
                <input
                  id="org-slug"
                  placeholder="my-org"
                  value={orgSlug}
                  onChange={(e) => {
                    setOrgSlug(toSlug(e.target.value));
                    setSlugManuallyEdited(true);
                  }}
                  className="field-sizing-content max-w-full rounded-full bg-casuro-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground outline-none placeholder:text-muted-foreground/50 focus:text-casuro-dark"
                />
              </div>
            </div>
          </div>
          {createError && (
            <p role="alert" className="text-sm text-destructive">
              {createError}
            </p>
          )}
          <DialogFooter>
            <Button
              onClick={handleCreateOrganization}
              disabled={creating || !orgName.trim()}
            >
              {creating ? "Creating…" : "Create organization"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** What createOrganization refused with, in words for the dialog. */
function createErrorMessage(error: unknown): string {
  if (error instanceof ConvexError) {
    const data = error.data as unknown;
    if (typeof data === "string") return data;
    if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
      return data.message;
    }
  }
  return "Could not create the organization. Please try again.";
}
