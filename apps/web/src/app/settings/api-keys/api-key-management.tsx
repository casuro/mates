"use client";

import { SettingsNote, TABLE_SLAB } from "@/components/settings/kit";
import { useState } from "react";
import { useAction, useQuery, useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Copy, DotsThree, Eye, EyeSlash, Plus, Trash } from "@phosphor-icons/react/ssr";
import { PRODUCT_NAME } from "@/lib/site";
interface APIKeyManagementProps {
  organizationId: Id<"organizations"> | null;
}

export function APIKeyManagement({ organizationId }: APIKeyManagementProps) {
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newApiKey, setNewApiKey] = useState<string | null>(null);
  const [showNewKey, setShowNewKey] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // API key queries and mutations
  const apiKeys = useQuery(
    api.workspace.apiKeys.list,
    organizationId ? { organizationId } : "skip"
  );
  const createApiKey = useAction(api.workspace.apiKeys.create);
  const deactivateApiKey = useMutation(api.workspace.apiKeys.deactivate);
  const deleteApiKey = useMutation(api.workspace.apiKeys.deleteKey);

  const handleCreateApiKey = async () => {
    if (!newKeyName.trim()) {
      toast.error("Error", {
        description: "Please enter a name for the API key.",
      });
      return;
    }

    if (!organizationId) {
      toast.error("Error", {
        description: "Organization not found. Please try refreshing the page.",
      });
      return;
    }

    setIsCreating(true);
    try {
      const result = await createApiKey({
        organizationId,
        name: newKeyName.trim(),
      });

      setNewApiKey(result.apiKey);
      setNewKeyName("");
      toast.success("API Key Created", {
        description: "Your new API key has been created successfully.",
      });
    } catch {
      toast.error("Error", {
        description: "Failed to create API key. Please try again.",
      });
    } finally {
      setIsCreating(false);
    }
  };

  const handleDeactivateApiKey = async (apiKeyId: Id<"apiKeys">) => {
    if (!organizationId) return;

    try {
      await deactivateApiKey({
        organizationId,
        apiKeyId,
      });
      toast.success("API Key Deactivated", {
        description: "The API key has been deactivated.",
      });
    } catch {
      toast.error("Error", {
        description: "Failed to deactivate API key.",
      });
    }
  };

  const handleDeleteApiKey = async (apiKeyId: Id<"apiKeys">) => {
    if (!organizationId) return;

    try {
      await deleteApiKey({
        organizationId,
        apiKeyId,
      });
      toast.success("API Key Deleted", {
        description: "The API key has been permanently deleted.",
      });
    } catch {
      toast.error("Error", {
        description: "Failed to delete API key.",
      });
    }
  };

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied", {
        description: "API key copied to clipboard.",
      });
    } catch {
      toast.error("Error", {
        description: "Failed to copy to clipboard.",
      });
    }
  };

  const formatDate = (timestamp: number) => {
    return new Date(timestamp).toLocaleDateString();
  };

  const resetCreateDialog = () => {
    setIsCreateDialogOpen(false);
    setNewApiKey(null);
    setShowNewKey(false);
    setNewKeyName("");
  };

  return (
    <div className="space-y-3">
      <div>
        {/* The list's toolbar: the one action, on the right. */}
        <div className="flex items-center justify-end">
          <Dialog open={isCreateDialogOpen} onOpenChange={(open) => {
            if (open) {
              setIsCreateDialogOpen(true);
            } else {
              resetCreateDialog();
            }
          }}>
            <DialogTrigger asChild>
              <Button variant="casuroDark" size="sm" className="h-8 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium">
                <Plus className="size-3.5" />
                Create key
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Create API Key</DialogTitle>
                <DialogDescription>
                  {newApiKey
                    ? "Your API key has been created. Copy it now - you won't be able to see it again."
                    : "Create a new API key for external integrations."
                  }
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                {!newApiKey ? (
                  <>
                    <div>
                      <Label htmlFor="keyName" className="text-sm font-medium text-casuro-dark/80 mb-2">Key Name</Label>
                      <Input
                        id="keyName"
                        value={newKeyName}
                        onChange={(e) => setNewKeyName(e.target.value)}
                        placeholder="e.g., Production environment API"
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button
                        onClick={handleCreateApiKey}
                        disabled={!newKeyName.trim() || isCreating}
                      >
                        {isCreating ? "Creating..." : "Create Key"}
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <Label className="text-sm font-medium text-casuro-dark/80 mb-2">Your API Key</Label>
                      <div className="flex items-center gap-2">
                        <Input
                          value={showNewKey ? newApiKey : "•".repeat(newApiKey.length)}
                          readOnly
                          type={showNewKey ? "text" : "password"}
                        />
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={() => setShowNewKey(!showNewKey)}
                        >
                          {showNewKey ? <EyeSlash className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={() => copyToClipboard(newApiKey)}
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>
      <div>
        {!apiKeys?.length ? (
          <SettingsNote>No keys yet. Create one to let another system call {PRODUCT_NAME} for your organization.</SettingsNote>
        ) : (
          <div className={TABLE_SLAB}>
          <Table className="text-[13px] [&_tr]:border-0 [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-background/60 [&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3 [&_th]:text-[10px] [&_th]:font-medium [&_th]:tracking-[0.1em] [&_th]:text-muted-foreground [&_th]:uppercase">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Last Used</TableHead>
                <TableHead>Usage</TableHead>
                <TableHead className="w-[50px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {apiKeys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell className="font-medium">{key.name}</TableCell>
                  <TableCell className="font-mono text-[12px]">
                    {key.keyPrefix}...
                  </TableCell>
                  <TableCell>
                    <span
                      className={
                        key.isActive
                          ? "inline-flex h-5 items-center rounded-md bg-casuro-green/10 px-1.5 text-[12px] font-medium text-casuro-green"
                          : "inline-flex h-5 items-center rounded-md bg-casuro-muted px-1.5 text-[12px] font-medium text-casuro-dark/60"
                      }
                    >
                      {key.isActive ? "Active" : "Inactive"}
                    </span>
                  </TableCell>
                  <TableCell>{formatDate(key.createdAt)}</TableCell>
                  <TableCell>
                    {key.lastUsedAt ? formatDate(key.lastUsedAt) : "Never"}
                  </TableCell>
                  <TableCell>{key.usageCount}</TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon">
                          <DotsThree className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {key.isActive && (
                          <DropdownMenuItem
                            onClick={() => handleDeactivateApiKey(key.id)}
                          >
                            Deactivate
                          </DropdownMenuItem>
                        )}
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <DropdownMenuItem
                              onSelect={(e) => e.preventDefault()}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash className="h-4 w-4 mr-2" />
                              Delete
                            </DropdownMenuItem>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Delete API Key</AlertDialogTitle>
                              <AlertDialogDescription>
                                Are you sure you want to delete &quot;{key.name}&quot;? This action cannot be undone.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => handleDeleteApiKey(key.id)}
                                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                              >
                                Delete
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        )}
      </div>
    </div>
  );
}
