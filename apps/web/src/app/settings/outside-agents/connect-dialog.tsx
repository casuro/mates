"use client";

import { useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { ArrowUpRight, Check, CheckCircle, CircleNotch, Copy } from "@phosphor-icons/react/ssr";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CONNECT_KINDS, DOTS_PROGRESS, serverUrlOf, type ConnectField, type ConnectStep, type Progress } from "@/lib/outside-connect";
import { cn } from "@/lib/utils";
import { OUTSIDE_KINDS, type OutsideKind } from "../../../../convex/lib/outsideKinds";
import { PRODUCT_NAME } from "@/lib/site";

// Connecting an outside agent: every step a person does, in order, with a
// copy button for all they paste. The steps are data, one list per kind
// (lib/outside-connect.ts). The code is shown here once and kept nowhere,
// so the second half closes only on purpose.

export type Connection = {
  agentId: Id<"mateOutsideAgents">;
  /** Left out for a kind that signs in instead. */
  token?: string;
  /** When the agent last called with an earlier code. */
  seenBefore?: number;
  /** For an agent Casuro already has: a new code, or its steps once more. */
  again?: boolean;
};

const serverUrl = (kind: OutsideKind) => serverUrlOf(kind, process.env.NEXT_PUBLIC_AGENTS_MCP_URL, window.location.origin);

/** An outside agent calls from the internet, so an address on this computer never works. */
const onThisComputer = (kind: OutsideKind) => /^https?:\/\/(localhost|[^/:]+\.localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(serverUrl(kind));

export function errorText(error: unknown): string {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : "Something went wrong. Try again.";
}

export function ConnectDialog({
  organizationId,
  kind,
  connection,
  progress,
  onConnected,
  onClose,
}: {
  organizationId: Id<"organizations">;
  kind: OutsideKind;
  /** Set once Casuro has the agent: the second half. */
  connection: Connection | null;
  /** "connected" once the agent has called Casuro with this code, or watches it. */
  progress: Progress;
  onConnected: (connection: Connection) => void;
  onClose: () => void;
}) {
  // The code cannot be shown again, so closing before it was used is asked twice.
  const [leaving, setLeaving] = useState(false);
  const close = () => (connection?.token && progress !== "connected" && !leaving ? setLeaving(true) : onClose());
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        // The second half opens at its top, not where the first was scrolled to.
        key={connection ? "after" : "before"}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto sm:max-w-[540px] [&>*]:min-w-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => connection?.token && event.preventDefault()}
      >
        {connection ? (
          <AfterSteps kind={kind} connection={connection} progress={progress} leaving={leaving} onStay={() => setLeaving(false)} onClose={close} />
        ) : (
          <BeforeSteps kind={kind} organizationId={organizationId} onConnected={onConnected} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function BeforeSteps({
  organizationId,
  kind,
  onConnected,
  onClose,
}: {
  organizationId: Id<"organizations">;
  kind: OutsideKind;
  onConnected: (connection: Connection) => void;
  onClose: () => void;
}) {
  const product = OUTSIDE_KINDS[kind].defaultName;
  const { before } = CONNECT_KINDS[kind];
  const connect = useMutation(api.mates.outsideSettings.connect);
  const [values, setValues] = useState<Record<ConnectField, string>>({ name: product, webhookUrl: "", webhookKey: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unreachable = onThisComputer(kind);
  const asked = before.flatMap((step) => (step.field ? [step.field.name] : []));
  const ready = !unreachable && asked.every((name) => values[name].trim());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onConnected(await connect({ organizationId, kind, ...values }));
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Connect {product}</DialogTitle>
      </DialogHeader>
      {unreachable && (
        <p role="alert" className="text-[13px] leading-5 text-destructive">
          {product} cannot reach {PRODUCT_NAME} on this computer. Open {PRODUCT_NAME} at its public address first.
        </p>
      )}
      <Steps steps={before} values={values} onValue={(name, value) => setValues((all) => ({ ...all, [name]: value }))} />
      {error && <p role="alert" className="text-[13px] leading-5 text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!ready || busy}>{busy ? "Saving..." : "Next"}</Button>
      </DialogFooter>
    </form>
  );
}

function AfterSteps({
  kind,
  connection,
  progress,
  leaving,
  onStay,
  onClose,
}: {
  kind: OutsideKind;
  connection: Connection;
  progress: Progress;
  /** Asked to close before the bot has called. */
  leaving: boolean;
  onStay: () => void;
  onClose: () => void;
}) {
  const connected = progress === "connected";
  const asking = leaving && !connected;
  const product = OUTSIDE_KINDS[kind].defaultName;
  const { before, after, again } = CONNECT_KINDS[kind];
  const given = { url: serverUrl(kind), token: connection.token ?? "" };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{connection.again && again ? "Use the new code" : `Connect ${product}`}</DialogTitle>
      </DialogHeader>
      <Steps steps={(connection.again && again ? again : after)(given)} from={connection.again ? 1 : before.length + 1} />
      {/* In view wherever the steps are scrolled to, so the question is seen from the cross at the top. */}
      <div className="sticky -bottom-6 -mx-6 -mb-6 flex items-center justify-between gap-3 bg-background px-6 py-4">
        <p role="status" className="flex min-w-0 items-center gap-2 text-[14px] leading-5 font-medium text-casuro-dark">
          {asking ? null : connected ? (
            <CheckCircle weight="fill" className="size-5 shrink-0 text-casuro-green" />
          ) : (
            <CircleNotch className="size-5 shrink-0 animate-spin text-casuro-dark/45" />
          )}
          {asking ? "The code will not be shown again" : kind === "dots" ? DOTS_PROGRESS[progress] : connected ? "Connected" : `Waiting for ${product}`}
        </p>
        <div className="flex shrink-0 gap-2">
          {asking && <Button onClick={onStay}>Go back</Button>}
          <Button variant={connected ? "default" : "outline"} onClick={onClose}>{connected ? "Done" : "Close"}</Button>
        </div>
      </div>
    </>
  );
}

function Steps({
  steps,
  from = 1,
  values,
  onValue,
}: {
  steps: ConnectStep[];
  /** The first one's number. */
  from?: number;
  values?: Record<ConnectField, string>;
  onValue?: (name: ConnectField, value: string) => void;
}) {
  return (
    <ol className="grid gap-4">
      {steps.map(({ text, field, copy, link }, i) => (
        <Step key={i} n={from + i} text={bold(text)}>
          {link && (
            <a
              href={link.href}
              target="_blank"
              rel="noreferrer"
              className="flex w-fit items-center gap-1 text-[13px] leading-5 text-casuro-blue underline-offset-2 hover:underline"
            >
              {link.label}
              <ArrowUpRight aria-hidden className="size-3" />
            </a>
          )}
          {copy && <CopyField {...copy} />}
          {field && values && onValue && (
            <Field aria-label={field.label} value={values[field.name]} onChange={(value) => onValue(field.name, value)} {...INPUT[field.name]} />
          )}
        </Step>
      ))}
    </ol>
  );
}

const INPUT: Record<ConnectField, Omit<ComponentProps<"input">, "onChange">> = {
  name: { maxLength: 80 },
  webhookUrl: { placeholder: "https://" },
  webhookKey: { type: "password", autoComplete: "new-password" },
};

/** A step's **names on the other screen**, set bold. */
function bold(text: string): ReactNode[] {
  return text.split("**").map((part, i) => (i % 2 ? <span key={i} className="font-semibold">{part}</span> : part));
}

function Step({ n, text, children }: { n: number; text: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-casuro-muted text-[11px] font-medium text-casuro-dark/70 tabular-nums">
        {n}
      </span>
      <div className="grid min-w-0 flex-1 gap-2">
        <p className="text-[14px] leading-5 text-casuro-dark">{text}</p>
        {children}
      </div>
    </li>
  );
}

function Field({ onChange, ...input }: { onChange: (value: string) => void } & Omit<ComponentProps<"input">, "onChange">) {
  return <Input autoComplete="off" spellCheck={false} {...input} onChange={(event) => onChange(event.target.value)} />;
}

function CopyField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the text instead.");
    }
  };
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-lg bg-casuro-muted py-1 pr-1 pl-3">
      <span className={cn("max-h-40 min-w-0 flex-1 overflow-y-auto py-1 leading-5 whitespace-pre-wrap text-casuro-dark select-all", mono ? "font-mono text-[12px] break-all" : "text-[13px]")}>
        {value}
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? "Copied" : `Copy ${label}`}
        className={cn(
          "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-casuro-dark/25",
          copied ? "text-casuro-green" : "text-casuro-dark/55 hover:bg-background hover:text-casuro-dark",
        )}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}
