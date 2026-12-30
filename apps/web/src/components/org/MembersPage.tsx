"use client";

import { cn } from "@/lib/utils";
import { SettingsSearch, TABLE_SLAB } from "@/components/settings/kit";
import * as React from "react";
import { DotsThreeVertical } from "@phosphor-icons/react/ssr";
import { toast } from "sonner";
import { ConvexError } from "convex/values";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useUser } from "@clerk/nextjs";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMutation } from "convex/react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { PRODUCT_NAME } from "@/lib/site";

/** How many members the list shows before "Show all". */
const FIRST_MEMBERS = 25;

const ROLES = [
  { id: "owner", label: "Owner" },
  { id: "admin", label: "Admin" },
  { id: "recruiter", label: "Recruiter" },
  { id: "hiring_manager", label: "Hiring Manager" },
  { id: "interviewer", label: "Interviewer" },
  { id: "member", label: "Member" },
  { id: "viewer", label: "Viewer" },
] as const;

type MembersPageProps = {
  orgId: string | null;
  showActions: boolean;
};

export function MembersPage({ orgId, showActions }: MembersPageProps) {
  const { user } = useUser();
  const myUserDoc = useQuery(
    api.core.users.index.getUser,
    user ? { clerkId: user.id } : "skip"
  ) as any;
  const [search, setSearch] = React.useState<string>("");

  const membershipsList = useQuery(
    api.core.users.memberships.listForOrg as any,
    orgId ? ({ orgId } as any) : ("skip" as any)
  ) as any[] | undefined;

  const iAmOwner = Boolean(
    membershipsList?.some(
      (m: any) => m.userId === myUserDoc?._id && m.role === "owner" && m.status === "active",
    ),
  );

  const userIds = React.useMemo(
    () => (membershipsList || []).map((m: any) => m.userId),
    [membershipsList]
  );

  const usersList = useQuery(
    api.core.users.index.getByIds,
    userIds && userIds.length > 0 ? ({ userIds } as any) : "skip"
  ) as any[] | undefined;

  const usersById = React.useMemo(() => {
    const map: Record<string, any> = {};
    for (const u of usersList || []) map[u._id] = u;
    return map;
  }, [usersList]);

  const formatDateShort = (ms?: number) => {
    if (!ms) return "—";
    const d = new Date(ms);
    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sept",
      "Oct",
      "Nov",
      "Dec",
    ];
    return `${d.getDate()} ${months[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}`;
  };

  const allMembers = React.useMemo(() => {
    return (membershipsList || []).map((m: any) => {
      const user = usersById[m.userId];
      const source = m.sources?.includes("ats") ? "ats" : "casuro";

      return {
        membership: m,
        user,
        source,
      };
    });
  }, [membershipsList, usersById]);

  const [showAll, setShowAll] = React.useState(false);
  const filteredMembers = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return allMembers.filter(({ user }) => {
      const name = user
        ? `${user.firstName || ""} ${user.lastName || ""}`.trim()
        : "";
      const email = user?.email || "";
      return name.toLowerCase().includes(q) || email.toLowerCase().includes(q);
    });
  }, [allMembers, search]);

  const displayedMembers = React.useMemo(() => {
    if (search.trim()) return filteredMembers;
    return showAll ? allMembers : allMembers.slice(0, FIRST_MEMBERS);
  }, [allMembers, filteredMembers, search, showAll]);

  // Invite form state
  const [inviteOpen, setInviteOpen] = React.useState<boolean>(false);
  const [inviteEmails, setInviteEmails] = React.useState<string>("");
  const [inviteRole, setInviteRole] = React.useState<string>("member");
  const [sending, setSending] = React.useState<boolean>(false);
  const sendInvite = useMutation(api.communication.emails.invites.create);
  const issueInviteLink = useMutation(api.communication.emails.invites.issueLink);
  const resendInvite = useMutation(api.communication.emails.invites.resend);
  const pendingInvites = useQuery(
    api.communication.emails.invites.pendingForOrg,
    showActions && orgId ? ({ orgId } as any) : "skip"
  );
  // Open invites keyed by the membership row they belong to.
  const inviteByMembership = React.useMemo(() => {
    const map: Record<string, NonNullable<typeof pendingInvites>[number]> = {};
    for (const inv of pendingInvites || []) map[inv.membershipId] = inv;
    return map;
  }, [pendingInvites]);
  const removeMember = useMutation(api.core.users.memberships.remove);
  const updateMemberRole = useMutation(api.core.users.memberships.updateRole);
  const toggleDisabled = useMutation(api.core.users.memberships.toggleDisabled);

  function parseEmails(input: string): string[] {
    return input
      .split(/[\n,\s]+/)
      .map((e: any) => e.trim().toLowerCase())
      .filter((e) => e.length > 0 && /.+@.+\..+/.test(e));
  }

  const canSend =
    !!orgId && !!myUserDoc?._id && parseEmails(inviteEmails).length > 0;

  const handleRemoveMember = async (userId: string) => {
    if (!orgId) return;
    try {
      await removeMember({ orgId, userId } as any);
    } catch (error) {
      toast.error("This person could not be removed", { description: errorMessage(error) });
    }
  };

  const handleUpdateRole = async (userId: string, newRole: string) => {
    if (!orgId) return;
    try {
      await updateMemberRole({ orgId, userId, role: newRole } as any);
    } catch (error) {
      toast.error("The role could not be changed", { description: errorMessage(error) });
    }
  };

  const handleToggleDisabled = async (userId: string) => {
    if (!orgId) return;
    try {
      await toggleDisabled({ orgId, userId } as any);
    } catch (error) {
      toast.error("This could not be changed", { description: errorMessage(error) });
    }
  };

  const errorMessage = (error: unknown) =>
    error instanceof ConvexError
      ? String(error.data)
      : error instanceof Error
        ? error.message
        : String(error);

  const handleSendInvites = async () => {
    if (!canSend) return;
    try {
      setSending(true);
      const emails = parseEmails(inviteEmails);
      const failed: string[] = [];
      for (const email of emails) {
        try {
          await sendInvite({
            orgId,
            email,
            role: inviteRole,
            invitedByUserId: myUserDoc._id,
          } as any);
        } catch (error) {
          console.error("Failed to create invite for", email, error);
          failed.push(`${email}: ${errorMessage(error)}`);
        }
      }
      const sent = emails.length - failed.length;
      if (sent > 0) {
        toast.success(
          sent === 1 ? "Invitation sent" : `${sent} invitations sent`
        );
      }
      if (failed.length > 0) {
        toast.error("Some invitations were not sent", {
          description: failed.join("\n"),
        });
      }
      if (failed.length === 0) {
        setInviteEmails("");
        setInviteRole("member");
        setInviteOpen(false);
      }
    } finally {
      setSending(false);
    }
  };

  const handleCopyInviteLink = async (inviteId: string) => {
    try {
      const { token, email } = await issueInviteLink({ inviteId } as any);
      const url = `${window.location.origin}/auth/invitation/${encodeURIComponent(token)}`;
      await navigator.clipboard.writeText(url);
      toast.success("Invite link copied", {
        description: `Share it with ${email}. Only they can accept it.`,
      });
    } catch (error) {
      toast.error("Could not copy the invite link", {
        description: errorMessage(error),
      });
    }
  };

  const handleResendInvite = async (inviteId: string, email: string) => {
    try {
      await resendInvite({ inviteId } as any);
      toast.success(`Invitation resent to ${email}`);
    } catch (error) {
      toast.error("Could not resend the invitation", {
        description: errorMessage(error),
      });
    }
  };

  return (
    <section>
      {/* The list's toolbar: find someone on the left, invite on the right. */}
      <div className="mb-3 flex items-center justify-between gap-3">
        <SettingsSearch value={search} onChange={setSearch} label="Search members" />
        {showActions && (
          <Button
            size="sm"
            variant="casuroDark"
            className="h-8 shrink-0 rounded-lg px-3.5 text-[13px] font-medium"
            onClick={() => setInviteOpen((v) => !v)}
          >
            {inviteOpen ? "Close" : "Invite people"}
          </Button>
        )}
      </div>
      <div className="space-y-3">

        {/* Invite card */}
        {inviteOpen && showActions && (
          <div className="rounded-xl border border-casuro-dark/10 bg-background p-4">
            <div className="mb-2 text-[14px] font-medium text-casuro-dark">Invite people</div>
            <div className="grid gap-2">
              <Label htmlFor="invite-emails" className="text-xs">
                Email addresses
              </Label>
              <Textarea
                id="invite-emails"
                placeholder="alice@example.com, bob@example.com"
                value={inviteEmails}
                onChange={(e) => setInviteEmails(e.target.value)}
                className="min-h-[84px] text-[13px] shadow-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2">
                  <Label className="text-xs">Role</Label>
                  <Select value={inviteRole} onValueChange={setInviteRole}>
                    <SelectTrigger size="sm">
                      <SelectValue placeholder="Select role" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="admin">Admin</SelectItem>
                      <SelectItem value="recruiter">Recruiter</SelectItem>
                      <SelectItem value="hiring_manager">
                        Hiring Manager
                      </SelectItem>
                      <SelectItem value="interviewer">Interviewer</SelectItem>
                      <SelectItem value="member">Member</SelectItem>
                      <SelectItem value="viewer">Viewer</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs"
                    onClick={() => {
                      setInviteOpen(false);
                      setInviteEmails("");
                      setInviteRole("member");
                    }}
                    disabled={sending}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="casuroDark"
                    className="h-8 text-xs"
                    onClick={handleSendInvites}
                    disabled={!canSend || sending}
                  >
                    {sending ? "Sending…" : "Send invitation"}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Members table */}
        <div className={TABLE_SLAB}>
          <Table className="w-full text-[13px] [&_tr]:border-0">
            <TableHeader>
              <TableRow className="hover:bg-transparent border-none">
                <TableHead className="h-9 px-3 py-2 text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase w-[35%]">
                  Member
                </TableHead>
                <TableHead className="h-9 px-3 py-2 text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase w-[18%]">
                  Status
                </TableHead>
                <TableHead className="h-9 px-3 py-2 text-[10px] font-medium tracking-[0.1em] text-muted-foreground uppercase w-[17%]">
                  Role
                </TableHead>
                {showActions && (
                  <TableHead className="h-9 px-3 py-2 w-[12%]"></TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {membershipsList === undefined && (
                <TableRow>
                  <TableCell
                    colSpan={showActions ? 6 : 5}
                    className="px-4 py-4 text-[13px] text-casuro-dark/55"
                  >
                    Loading…
                  </TableCell>
                </TableRow>
              )}
              {displayedMembers.length === 0 &&
                membershipsList !== undefined && (
                  <TableRow>
                    <TableCell
                      colSpan={showActions ? 6 : 5}
                      className="px-4 py-4 text-[13px] text-casuro-dark/55"
                    >
                      {search.trim() ? "No members found." : "No members yet."}
                    </TableCell>
                  </TableRow>
                )}
              {displayedMembers.map(({ membership, user, source }) => {
                const name =
                  user?.firstName || user?.lastName
                    ? `${user?.firstName || ""} ${user?.lastName || ""}`.trim()
                    : user?.email || "Member";
                const email = user?.email;
                const roleLabel = membership?.role || "viewer";
                const status = membership?.status || "unknown";
                const rowKey = membership?._id || `ext-${user?._id}`;
                // An owner is an owner's to change, and nobody changes themselves.
                const canChange =
                  showActions &&
                  membership?.userId !== myUserDoc?._id &&
                  (roleLabel !== "owner" || iAmOwner);
                const canUpdateRole = canChange && status !== "disabled";
                const invite =
                  status === "invited" && membership?._id
                    ? inviteByMembership[membership._id]
                    : undefined;
                const inviteHint = !invite
                  ? null
                  : invite.emailStatus === "failed"
                    ? { text: "Email failed", tone: "text-destructive" }
                    : invite.expired
                      ? { text: "Expired", tone: "text-muted-foreground" }
                      : invite.emailStatus === "pending"
                        ? { text: "Sending…", tone: "text-muted-foreground" }
                        : null;

                return (
                  <TableRow
                    key={rowKey}
                    className="transition-colors hover:bg-background/60"
                  >
                    <TableCell className="px-3 py-2">
                      <HoverCard>
                        <HoverCardTrigger asChild>
                          <div className="flex items-center gap-3 cursor-default">
                            <Avatar className="size-7">
                              <AvatarImage src={user?.imageUrl || undefined} />
                              <AvatarFallback className="text-[11px]">
                                {(name || "?").slice(0, 1).toUpperCase()}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-casuro-dark">
                                {name}
                              </div>
                              {email && (
                                <div className="truncate text-[12px] text-casuro-dark/55">
                                  {email}
                                </div>
                              )}
                            </div>
                          </div>
                        </HoverCardTrigger>
                        <HoverCardContent className="w-64 p-3 text-xs">
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-muted-foreground">
                                Source
                              </span>
                              <Badge
                                variant={
                                  source === "ats" ? "default" : "secondary"
                                }
                                className="text-[10px] font-medium"
                              >
                                {source === "ats" ? "ATS" : PRODUCT_NAME}
                              </Badge>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-muted-foreground">
                                Joined on
                              </span>
                              <span>
                                {membership?.createdAt
                                  ? formatDateShort(membership.createdAt)
                                  : "—"}
                              </span>
                            </div>
                          </div>
                        </HoverCardContent>
                      </HoverCard>
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      {/* A quiet pill: colour is for the state, not for weight. */}
                      <span
                        className={cn(
                          "inline-flex h-5 items-center rounded-md px-1.5 text-[12px] font-medium",
                          status === "active"
                            ? "bg-casuro-green/10 text-casuro-green"
                            : status === "disabled"
                              ? "bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400"
                              : "bg-casuro-muted text-casuro-dark/60",
                        )}
                      >
                        {status.charAt(0).toUpperCase() + status.slice(1)}
                      </span>
                      {inviteHint && (
                        <span
                          className={`ml-2 text-[11px] whitespace-nowrap ${inviteHint.tone}`}
                          title={invite?.emailError}
                        >
                          {inviteHint.text}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-2">
                      {canUpdateRole ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[11px] font-medium"
                            >
                              {String(roleLabel).replaceAll("_", " ")}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start">
                            {ROLES.filter(({ id }) => id !== "owner" || (iAmOwner && status === "active")).map(({ id, label }) => (
                              <DropdownMenuItem
                                key={id}
                                onClick={() => handleUpdateRole(membership.userId, id)}
                                disabled={roleLabel === id}
                              >
                                {label}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : (
                        <Badge
                          variant="casuroDarkOutline"
                          className="text-[11px] font-medium"
                        >
                          {String(roleLabel).replaceAll("_", " ")}
                        </Badge>
                      )}
                    </TableCell>
                    {showActions && (
                      <TableCell className="px-3 py-2 text-right">
                        {(canChange || invite) && <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0"
                            >
                              <DotsThreeVertical className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {invite && (
                              <>
                                <DropdownMenuItem
                                  onClick={() =>
                                    handleCopyInviteLink(invite._id)
                                  }
                                >
                                  Copy invite link
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onClick={() =>
                                    handleResendInvite(invite._id, invite.email)
                                  }
                                >
                                  Resend invitation
                                </DropdownMenuItem>
                              </>
                            )}
                            {canChange && (status === "active" || status === "disabled") && (
                              <DropdownMenuItem
                                onClick={() =>
                                  handleToggleDisabled(membership.userId)
                                }
                              >
                                {status === "disabled" ? "Enable" : "Disable"}
                              </DropdownMenuItem>
                            )}
                            {canChange && (
                              <DropdownMenuItem
                                className="text-destructive"
                                onClick={() =>
                                  handleRemoveMember(membership.userId)
                                }
                              >
                                Remove user
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {!search.trim() && !showAll && allMembers.length > FIRST_MEMBERS && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="w-full cursor-pointer px-3 py-2.5 text-left text-[13px] text-casuro-dark/55 hover:text-casuro-dark"
            >
              Show all {allMembers.length} members
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
