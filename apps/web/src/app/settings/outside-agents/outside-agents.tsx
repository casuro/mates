"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { DotsThree, Key, ListNumbers, Plus, Trash } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { OUTSIDE_KINDS, type OutsideKind } from "../../../../convex/lib/outsideKinds";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { SettingsCard, SettingsNote, SettingsRow } from "@/components/settings/kit";
import { cn } from "@/lib/utils";
import { OutsideAgentPicture, jobLabel } from "@/components/mates/outside-agent";
import { CONNECTABLE, CONNECT_KINDS, DOTS_PROGRESS, dotsProgress, type Progress } from "@/lib/outside-connect";
import { ConnectDialog, errorText, type Connection } from "./connect-dialog";

type Agent = FunctionReturnType<typeof api.mates.outsideSettings.list>[number];
type Task = Agent["tasks"][number];
type Confirming = { kind: "remove" | "code"; agent: Agent };

const STATE_COLOR: Record<Task["state"], string> = {
  submitted: "bg-casuro-muted text-casuro-dark/60",
  working: "bg-casuro-blue/10 text-casuro-blue",
  completed: "bg-casuro-green/10 text-casuro-green",
  rejected: "bg-casuro-orange/10 text-casuro-orange",
  failed: "bg-destructive/10 text-destructive",
  canceled: "bg-casuro-muted text-casuro-dark/60",
};

const SWITCH = "shrink-0 data-[state=checked]:bg-casuro-dark data-[state=unchecked]:bg-casuro-dark/15";

const ago = (at: number) => formatDistanceToNow(at, { addSuffix: true });

export function OutsideAgents({ organizationId }: { organizationId: Id<"organizations"> | null }) {
  const agents = useQuery(api.mates.outsideSettings.list, organizationId ? { organizationId } : "skip");
  const [connecting, setConnecting] = useState<OutsideKind | null>(null);
  // Holds the code only while the dialog shows it.
  const [connection, setConnection] = useState<Connection | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const shown = agents?.find((a) => a.agentId === connection?.agentId);
  // A call made with this code, not one from before it.
  const progress: Progress =
    connection && shown?.kind === "dots"
      ? dotsProgress(shown)
      : connection && (shown?.lastSeenAt ?? 0) > (connection.seenBefore ?? 0)
        ? "connected"
        : "waiting";
  // A new code is for an agent already in the list; a new agent is not there yet.
  const kind = connecting ?? shown?.kind;

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="casuroDark" size="sm" className="h-8 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium" disabled={!organizationId}>
              <Plus className="size-3.5" />
              Connect agent
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {CONNECTABLE.map((id) => (
              <DropdownMenuItem key={id} className="cursor-pointer gap-2" onSelect={() => setConnecting(id)}>
                <OutsideAgentPicture kind={id} size={18} />
                {OUTSIDE_KINDS[id].defaultName}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {agents === undefined ? (
        <Skeleton className="h-[72px] rounded-xl" />
      ) : agents.length === 0 ? (
        <SettingsNote>No agents yet.</SettingsNote>
      ) : (
        agents.map((agent) => <AgentCard key={agent.agentId} agent={agent} onConfirm={setConfirming} onSteps={() => setConnection({ agentId: agent.agentId, again: true })} />)
      )}

      {organizationId && kind && (
        <ConnectDialog
          organizationId={organizationId}
          kind={kind}
          connection={connection}
          progress={progress}
          onConnected={setConnection}
          onClose={() => {
            setConnecting(null);
            setConnection(null);
          }}
        />
      )}
      {confirming && <ConfirmDialog confirming={confirming} onClose={() => setConfirming(null)} onCode={setConnection} />}
    </div>
  );
}

function AgentCard({
  agent,
  onConfirm,
  onSteps,
}: {
  agent: Agent;
  onConfirm: (next: Confirming) => void;
  /** Shows the steps again: for a kind with no code, nothing in them is secret. */
  onSteps: () => void;
}) {
  const setEnabled = useMutation(api.mates.outsideSettings.setEnabled);
  const [saving, setSaving] = useState(false);
  const setAutoSend = useMutation(api.mates.outsideSettings.setAutoSend);
  const save = async (change: () => Promise<unknown>) => {
    setSaving(true);
    try {
      await change();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  const seen =
    agent.kind === "dots" && !agent.watching
      ? DOTS_PROGRESS[dotsProgress(agent)]
      : agent.lastSeenAt
        ? `Last seen ${ago(agent.lastSeenAt)}`
        : "Not connected yet";

  return (
    <SettingsCard>
      <SettingsRow
        media={<OutsideAgentPicture kind={agent.kind} size={24} className={agent.enabled ? undefined : "opacity-45"} />}
        title={
          <span className={cn("block truncate", !agent.enabled && "text-casuro-dark/45")} title={agent.name}>
            {agent.name}
          </span>
        }
        description={agent.enabled ? seen : `Off · ${seen}`}
      >
        <Switch
          aria-label={agent.name}
          checked={agent.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => void save(() => setEnabled({ agentId: agent.agentId, enabled }))}
          className={SWITCH}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${agent.name} options`}
              className="-mr-1.5 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-casuro-dark/60 transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
            >
              <DotsThree weight="bold" className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {CONNECT_KINDS[agent.kind].again ? (
              // Off, no code of its works, so a new one could not be tried.
              <DropdownMenuItem disabled={!agent.enabled} className="cursor-pointer gap-2" onSelect={() => onConfirm({ kind: "code", agent })}>
                <Key className="size-4" />
                New code
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled={!agent.enabled} className="cursor-pointer gap-2" onSelect={onSteps}>
                <ListNumbers className="size-4" />
                Setup steps
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="cursor-pointer gap-2 text-destructive focus:text-destructive"
              onSelect={() => onConfirm({ kind: "remove", agent })}
            >
              <Trash className="size-4" />
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SettingsRow>
      {/* Under the name and the switch above it. */}
      <SettingsRow title={<span className="font-normal">Ask before sending</span>} className="py-2.5 pr-[2.875rem] pl-[calc(1.75rem+24px)]">
        <Switch
          aria-label={`Ask before sending to ${agent.name}`}
          checked={!agent.autoSend}
          disabled={saving}
          onCheckedChange={(ask) => void save(() => setAutoSend({ agentId: agent.agentId, on: !ask }))}
          className={SWITCH}
        />
      </SettingsRow>
      {agent.tasks.length > 0 && (
        <ul aria-label="Recent tasks" className="py-1.5">
          {agent.tasks.map((task) => (
            <li key={task.taskId} className="flex items-center gap-3 px-4 py-1.5 text-[13px] leading-5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-casuro-dark/80" title={task.title}>{task.title}</p>
                {task.state === "failed" && task.reason && <p className="text-[12px] leading-4 text-casuro-dark/55">{task.reason}</p>}
              </div>
              <span className="hidden shrink-0 text-casuro-dark/55 sm:inline">{ago(task.createdAt)}</span>
              <span className="flex min-w-[70px] shrink-0 justify-end">
                <span className={cn("inline-flex h-5 items-center rounded-md px-1.5 text-[12px] font-medium", STATE_COLOR[task.state])}>
                  {jobLabel(task.state, agent.kind)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

/** Asked before what cannot be taken back: removing an agent, or replacing the code it uses. */
function ConfirmDialog({
  confirming: { kind, agent },
  onClose,
  onCode,
}: {
  confirming: Confirming;
  onClose: () => void;
  onCode: (connection: Connection) => void;
}) {
  const remove = useMutation(api.mates.outsideSettings.remove);
  const newToken = useMutation(api.mates.outsideSettings.newToken);
  const [busy, setBusy] = useState(false);
  const removing = kind === "remove";
  const confirm = async () => {
    setBusy(true);
    try {
      if (removing) await remove({ agentId: agent.agentId });
      else {
        const { token, seenBefore } = await newToken({ agentId: agent.agentId });
        onCode({ agentId: agent.agentId, token, seenBefore, again: true });
      }
      onClose();
    } catch (error) {
      toast.error(errorText(error));
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="break-words">{removing ? `Remove ${agent.name}?` : `New code for ${agent.name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {removing ? "Its tasks are deleted too. This cannot be undone." : "The old code stops working right away."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={removing ? "bg-destructive text-white hover:bg-destructive/90" : undefined}
            onClick={(event) => {
              // Stays open until the server has answered.
              event.preventDefault();
              void confirm();
            }}
          >
            {removing ? "Remove" : "Make new code"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
