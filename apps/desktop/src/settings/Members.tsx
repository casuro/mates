import { useEffect, useState } from "react";
import { areaClass, Button, Confirm, Dialog, Labelled, Segments, type MenuItem } from "../kit";
import { attempt, cn, errorText } from "../lib";
import type { GivenRole, Member, MembersSettings, SettingsApi } from "../types";
import { CloudPage, date, PersonPicture } from "./cloud";
import { Empty, Row, SearchField, Section, Select, Tag, Value } from "./kit";
import { Foot, RowMenu, useBusy, Wrong } from "./parts";

/** How many are listed before "Show all". */
const FIRST = 25;
const GIVEN: { id: GivenRole; label: string }[] = [{ id: "admin", label: "Admin" }, { id: "member", label: "Member" }];
/** "hiring_manager" is "Hiring manager": any older role is shown by its name. */
const words = (id: string) => { const w = id.replaceAll("_", " "); return w.charAt(0).toUpperCase() + w.slice(1); };
const emailsIn = (text: string) => [...new Set(text.toLowerCase().split(/[\s,;]+/).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))];

function InviteDialog({ api, onClose }: { api: SettingsApi; onClose: () => void }) {
  const [emails, setEmails] = useState(""), [role, setRole] = useState<GivenRole>("member"), [busy, setBusy] = useState(false), [wrong, setWrong] = useState(""), [sent, setSent] = useState(0);
  const count = emailsIn(emails).length;
  const send = async () => {
    setBusy(true); setWrong("");
    try {
      const got = await api.invite({ emails, role });
      if (!got.failed.length) return onClose();
      // What did not go out stays in the field, so it can be put right and sent again.
      setSent((n) => n + got.sent.length); setEmails(got.failed.map((f) => f.email).join("\n")); setWrong(got.failed.map((f) => `${f.email}: ${f.why}`).join("\n"));
    } catch (e) { setWrong(errorText(e)); }
    setBusy(false);
  };
  return (
    <Dialog wide title="Invite people" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (count && !busy) void send(); }}>
        <Labelled label="Email addresses"><textarea data-focus rows={4} spellCheck={false} value={emails} onChange={(e) => setEmails(e.target.value)} className={cn(areaClass, "leading-5")} /></Labelled>
        <div className="mt-3"><Segments label="Role" value={role} onChange={setRole} options={[GIVEN[1], GIVEN[0]]} /></div>
        {sent > 0 && <p role="status" className="mt-2 text-xs text-muted-foreground">{sent} sent</p>}
        {wrong && <Wrong>{wrong}</Wrong>}
        <Foot>
          <Button kind="plain" onClick={onClose}>{sent ? "Done" : "Cancel"}</Button>
          <Button type="submit" disabled={!count || busy}>{busy ? "Sending" : count > 1 ? `Send ${count} invitations` : "Send invitation"}</Button>
        </Foot>
      </form>
    </Dialog>
  );
}

function StatusTag({ of: p }: { of: Member }) {
  if (p.status === "active") return null;
  if (p.status !== "invited") return <Tag tone={p.status === "disabled" ? "bad" : "quiet"}>{words(p.status)}</Tag>;
  if (p.invite?.email === "failed") return <Tag tone="bad" title={p.invite.error ?? undefined}>Email failed</Tag>;
  if (p.invite?.expired) return <Tag tone="wait">Invitation expired</Tag>;
  return <Tag>{p.invite?.email === "sending" ? "Sending" : "Invited"}</Tag>;
}

function PersonRow({ of: p, ownerLooks, api, onRemove }: { of: Member; ownerLooks: boolean; api: SettingsApi; onRemove: () => void }) {
  const [, run] = useBusy(), [said, setSaid] = useState("");
  useEffect(() => { if (!said) return; const t = setTimeout(() => setSaid(""), 2500); return () => clearTimeout(t); }, [said]);
  // An owner is only an owner's to change, and nobody changes themselves.
  const mine = !p.isYou && (p.role !== "owner" || ownerLooks), invite = p.invite;
  const items: MenuItem[] = [
    ...(invite ? [
      { label: "Copy invite link", onPick: () => void run(async () => { await navigator.clipboard.writeText(await api.inviteLink(invite.id)); setSaid("Link copied"); }) },
      { label: "Send it again", onPick: () => void run(async () => { await api.resendInvite(invite.id); setSaid("Sent"); }) },
    ] : []),
    ...(mine && p.status === "active" ? [{ label: "Disable", onPick: () => void run(() => api.setDisabled(p.userId, true)) }] : []),
    ...(mine && p.status === "disabled" ? [{ label: "Enable", onPick: () => void run(() => api.setDisabled(p.userId, false)) }] : []),
    ...(mine ? [{ label: "Remove", danger: true, onPick: onRemove }] : []),
  ];
  const roles: { id: string; label: string }[] = GIVEN.some((r) => r.id === p.role) ? GIVEN : [{ id: p.role, label: words(p.role) }, ...GIVEN];
  return (
    <Row as="li" icon={<PersonPicture person={{ name: p.name || p.email, picture: p.picture }} size={28} />} value={p.name ? p.email : undefined}
      label={<span className="flex min-w-0 items-center gap-1.5"><span className="truncate" title={p.joinedAt ? `Joined ${date(p.joinedAt)}` : undefined}>{p.name || p.email}</span>{p.isYou && <Tag>You</Tag>}</span>}>
      {said ? <span role="status" className="text-xs text-muted-foreground">{said}</span> : <StatusTag of={p} />}
      <span className="flex w-[136px] justify-end">{mine && p.status !== "disabled"
        ? <Select label={`Role of ${p.name || p.email}`} value={p.role} options={roles} onSave={(to) => api.setRole(p.userId, to as GivenRole)} />
        : <Value className="pr-2">{words(p.role)}</Value>}</span>
      <span className="flex size-6">{items.length > 0 && <RowMenu label={`More for ${p.name || p.email}`} items={items} />}</span>
    </Row>
  );
}

function People({ people, api }: { people: Member[]; api: SettingsApi }) {
  const [sought, setSought] = useState(""), [whole, setWhole] = useState(false), [removing, setRemoving] = useState<Member | null>(null);
  const needle = sought.trim().toLowerCase(), found = needle ? people.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(needle)) : people;
  const shown = needle || whole ? found : found.slice(0, FIRST), ownerLooks = people.some((p) => p.isYou && p.role === "owner");
  return (
    <div className="flex flex-col gap-3">
      <SearchField label="Search members" value={sought} onChange={setSought} className="max-w-[280px]" />
      <Section>
        {shown.length ? <ul>{shown.map((p) => <PersonRow key={p.userId} of={p} ownerLooks={ownerLooks} api={api} onRemove={() => setRemoving(p)} />)}</ul> : <Empty>{needle ? "Nobody found" : "No members yet"}</Empty>}
        {shown.length < found.length && <div className="flex justify-center py-2"><Button kind="plain" small onClick={() => setWhole(true)}>Show all {found.length}</Button></div>}
      </Section>
      {removing && <Confirm title={`Remove ${removing.name || removing.email}?`} yes="Remove" onClose={() => setRemoving(null)} onYes={async () => { await attempt(api.removeMember(removing.userId)); setRemoving(null); }} />}
    </div>
  );
}

export default function Members() {
  const [inviting, setInviting] = useState(false);
  return (
    <CloudPage id="members" action={() => <Button onClick={() => setInviting(true)}>Invite people</Button>}>{(v: MembersSettings, api) => <>
      <People people={v.people} api={api} />
      {inviting && <InviteDialog api={api} onClose={() => setInviting(false)} />}
    </>}</CloudPage>
  );
}
