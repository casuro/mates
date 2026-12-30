import { useRef, useState } from "react";
import { X } from "../icons";
import { IconButton } from "../kit";
import { ago, useNow } from "../lib";
import type { ChannelType, LogKind, MatesSettings, SettingsApi, SharingAudience, SharingLevel } from "../types";
import { CloudPage } from "./cloud";
import { Empty, Figure, KeptSwitch, Row, Section, Select, Table, Tag, tdClass, trClass } from "./kit";
import { all, Rest, usePaged } from "./parts";

type Channel = { id: string; name: string };
const TYPES: { id: ChannelType; label: string }[] = [{ id: "public", label: "Public" }, { id: "private", label: "Private" }, { id: "direct", label: "Direct" }];
const KINDS: { id: LogKind; label: string }[] = [
  { id: "share", label: "Shares" }, { id: "approval", label: "Approvals" }, { id: "refusal", label: "Refusals" }, { id: "report", label: "Reports" },
  { id: "membership", label: "Members" }, { id: "lookup", label: "Lookups" }, { id: "policy", label: "Policy" }, { id: "message", label: "Messages" },
];
const quiet = "whitespace-nowrap text-muted-foreground", full = (at: number) => new Date(at).toLocaleString();

function Limit({ name, scope, audience, cell, api }: { name: string; scope: string; audience: SharingAudience; cell: MatesSettings["limits"][number]["cells"][SharingAudience]; api: SettingsApi }) {
  return <Select label={`${name}, ${audience === "owner" ? "with its owner" : "with others"}`} value={cell.limit ?? ""} options={all("No limit", cell.levels.map((l) => ({ id: l.id as string, label: l.name })))}
    onSave={(to) => api.setLimit({ scope, audience, level: (to || null) as SharingLevel | null })} className="w-[132px] [&>span]:grow [&>span]:text-left" />;
}

function Sharing({ of: v, api }: { of: MatesSettings; api: SettingsApi }) {
  return (
    <Section title="Discovery and sharing">
      <Row label="Only the owner can find a mate"><KeptSwitch label="Only the owner can find a mate" on={v.ownerOnly} onSave={(on) => api.setOwnerOnly(on)} /></Row>
      {v.limits.length > 0 && (
        <Table label="The most a mate shares" head={[{ name: "The most a mate shares" }, { name: "With its owner", className: "w-px" }, { name: "With others", className: "w-px" }]}>
          {v.limits.map((l) => (
            <tr key={l.scope} className={trClass}>
              <td className={`${tdClass} font-medium`}>{l.name}</td>
              {(["owner", "org_member"] as const).map((a) => <td key={a} className={tdClass}><Limit name={l.name} scope={l.scope} audience={a} cell={l.cells[a]} api={api} /></td>)}
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}

function Channels({ api, onOpen }: { api: SettingsApi; onOpen: (c: Channel) => void }) {
  const [type, setType] = useState<ChannelType | "">(""), now = useNow(60_000);
  const paged = usePaged(type, (cursor) => api.channels({ ...(type ? { type } : {}), cursor })), rows = paged.list?.rows ?? [];
  return (
    <Section title="Channels" action={<Select label="Type" value={type} options={all("Every type", TYPES) as { id: ChannelType | ""; label: string }[]} onChange={setType} />}>
      {rows.length > 0 && (
        <Table label="Channels" head={[{ name: "Channel" }, { name: "Type" }, { name: "Opened by" }, { name: "Members" }, { name: "Events", className: "text-right" }, { name: "Opened", className: "text-right" }]}>
          {rows.map((c) => (
            <tr key={c.id} className={trClass}>
              <td className={`${tdClass} w-full max-w-0`}>
                <button type="button" title={`Activity in ${c.name}`} onClick={() => onOpen(c)} className="block max-w-full truncate rounded-sm font-medium underline-offset-2 hover:underline">{c.name}</button>
                {c.purpose && <span className="block truncate text-xs text-muted-foreground">{c.purpose}</span>}
              </td>
              <td className={tdClass}><Tag>{TYPES.find((t) => t.id === c.type)?.label ?? c.type}</Tag></td>
              <td className={`${tdClass} max-w-[170px]`}><span className="block truncate" title={c.openedBy}>{c.openedBy}</span>{c.paidBy !== c.openedBy && <span className="block truncate text-xs text-muted-foreground">{c.paidBy} pays</span>}</td>
              <td className={`${tdClass} whitespace-nowrap tabular-nums`}>{c.members}{c.more && "+"}<span className="text-muted-foreground"> · {c.mates} {c.mates === 1 ? "mate" : "mates"}</span></td>
              <td className={`${tdClass} text-right tabular-nums`}>{c.events.toLocaleString("en-US")}</td>
              <td className={`${tdClass} text-right ${quiet}`} title={full(c.createdAt)}>{ago(c.createdAt, now)}</td>
            </tr>
          ))}
        </Table>
      )}
      {paged.list && !rows.length && paged.list.cursor === null && paged.list.error === undefined ? <Empty>No channels yet</Empty> : <Rest of={paged} />}
    </Section>
  );
}

function Requests({ of: r }: { of: MatesSettings["requests"] }) {
  const now = useNow(60_000);
  if (!r.open && !r.answered && !r.unanswered && !r.undelivered.length) return null;
  return <>
    <Section title="Requests between people" bare>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3">
        <Figure label="Open" value={r.open} /><Figure label="Answered" value={r.answered} /><Figure label="Not answered" value={r.unanswered} /><Figure label="Typical answer" value={r.medianMinutes === null ? "-" : `${r.medianMinutes} min`} />
      </div>
      {r.list.length > 0 && <Section className="mt-3"><ul>{r.list.map((q) => (
        <Row as="li" key={q.id} label={<>{q.asker} asked {q.person} <span className="font-normal text-muted-foreground">via {q.mate}</span></>} value={<span title={q.question}>{q.question}</span>}>
          <Tag tone={q.late ? "bad" : "quiet"}>{q.late ? "Past due, " : ""}{q.late ? q.state : q.state.charAt(0).toUpperCase() + q.state.slice(1)}</Tag><span className={`${quiet} min-w-9 text-right text-xs`} title={full(q.at)}>{ago(q.at, now)}</span>
        </Row>
      ))}</ul></Section>}
    </Section>
    {r.undelivered.length > 0 && <Section title="Not delivered this week"><ul>{r.undelivered.map((d) => (
      <Row as="li" key={d.id} label={`${d.mate}: ${d.type}`} value={<span title={d.error}>{d.error || "Unknown error"}</span>}><Tag>{d.tries} {d.tries === 1 ? "try" : "tries"}</Tag><span className={`${quiet} min-w-9 text-right text-xs`} title={full(d.at)}>{ago(d.at, now)}</span></Row>
    ))}</ul></Section>}
  </>;
}

function Activity({ mates, channel, onChannel, api }: { mates: MatesSettings["mates"]; channel: Channel | null; onChannel: (c: Channel | null) => void; api: SettingsApi }) {
  const [mateId, setMate] = useState(""), [kind, setKind] = useState<LogKind | "">(""), now = useNow(60_000);
  const paged = usePaged(`${mateId} ${kind} ${channel?.id ?? ""}`, (cursor) => api.log({ ...(mateId ? { mateId } : {}), ...(channel ? { channelId: channel.id } : {}), ...(kind ? { kinds: [kind] } : {}), cursor })), rows = paged.list?.rows ?? [];
  return (
    <Section title="Activity" action={<>
      {channel && <span className="flex h-7 max-w-[180px] min-w-0 items-center gap-0.5 rounded-md bg-tint/10 pl-2 text-[13px]"><span className="truncate">{channel.name}</span><IconButton label="Every channel" onClick={() => onChannel(null)}><X size={13} /></IconButton></span>}
      <Select label="Mate" find={mates.length > 8 ? "Find a mate" : undefined} value={mateId} options={all("Every mate", mates.map((m) => ({ id: m.mateId, label: `${m.name} · ${m.owner}` })))} onChange={setMate} className="max-w-[160px]!" />
      <Select label="Kind" value={kind} options={all("Every kind", KINDS) as { id: LogKind | ""; label: string }[]} onChange={setKind} />
    </>}>
      {rows.length > 0 && (
        <Table label="Activity" head={[{ name: "What happened" }, { name: "Kind" }, { name: "Where" }, { name: "When", className: "text-right" }]}>
          {rows.map((e) => (
            <tr key={e.id} className={trClass}>
              <td className={`${tdClass} w-full max-w-0 py-1.5!`}><span className="block font-medium">{e.said}</span>{e.text && <span data-selectable className="line-clamp-2 text-xs leading-[17px] break-words text-muted-foreground">{e.text}</span>}</td>
              <td className={tdClass}><Tag tone={e.kind === "refusal" ? "bad" : "quiet"}>{e.kindName}</Tag></td>
              <td className={`${tdClass} max-w-[150px]`}>{e.channelId
                ? <button type="button" title={e.where} onClick={() => onChannel({ id: e.channelId!, name: e.where })} className="block max-w-full truncate rounded-sm underline-offset-2 hover:underline">{e.where}</button>
                : <span className="block truncate text-muted-foreground">{e.where}</span>}</td>
              <td className={`${tdClass} text-right ${quiet}`} title={full(e.at)}>{ago(e.at, now)}</td>
            </tr>
          ))}
        </Table>
      )}
      {paged.list && !rows.length && paged.list.cursor === null && paged.list.error === undefined ? <Empty>Nothing yet</Empty> : <Rest of={paged} />}
    </Section>
  );
}

function Everything({ of: v, api }: { of: MatesSettings; api: SettingsApi }) {
  const [channel, setChannel] = useState<Channel | null>(null), activity = useRef<HTMLDivElement>(null);
  return <>
    <Sharing of={v} api={api} />
    <Channels api={api} onOpen={(c) => { setChannel({ id: c.id, name: c.name }); activity.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }} />
    <Requests of={v.requests} />
    <div ref={activity} className="min-w-0 scroll-mt-4"><Activity mates={v.mates} channel={channel} onChannel={setChannel} api={api} /></div>
  </>;
}

export default function Mates() {
  return <CloudPage id="mates">{(v, api) => <Everything of={v} api={api} />}</CloudPage>;
}
