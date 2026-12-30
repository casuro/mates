import { useState } from "react";
import { ModelMark } from "../ModelMark";
import type { UsageCall } from "../types";
import { credits, PersonPicture } from "./cloud";
import { Empty, SearchField, Section, Select, Table, tdClass, trClass } from "./kit";
import { kindColor } from "./kinds";
import { all, Rest, usePaged } from "./parts";

const at = (ms: number) => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const short = (model: string) => model.slice(model.indexOf("/") + 1);
const NONE: Record<UsageCall["state"], string> = { done: "-", settling: "Settling", failed: "Failed", none: "-" };

/** Every call of these days, the newest first. `mine`: the person's own, without who made them. The search looks in what has been read. */
export function Calls({ mine, days, kinds, people = [] }: { mine: boolean; days: 7 | 30 | 90; kinds: string[]; people?: { userId: string; name: string }[] }) {
  const api = window.api.settings!, [sought, setSought] = useState(""), [kind, setKind] = useState(""), [who, setWho] = useState("");
  const paged = usePaged(`${mine} ${days} ${kind} ${who}`, (cursor) => api.calls({ mine, days, ...(kind ? { kinds: [kind] } : {}), ...(who ? { people: [who] } : {}), cursor }));
  const needle = sought.trim().toLowerCase(), read = paged.list?.rows ?? [];
  const rows = needle ? read.filter((c) => `${c.person?.name ?? ""} ${c.site} ${c.subject ?? ""} ${c.model}`.toLowerCase().includes(needle)) : read;
  return (
    <Section title="Every call" action={<>
      <SearchField label="Search" value={sought} onChange={setSought} className="w-[150px]" />
      {!mine && people.length > 1 && <Select label="Who" find={people.length > 8 ? "Find a person" : undefined} value={who} options={all("Everyone", people.map((p) => ({ id: p.userId, label: p.name })))} onChange={setWho} className="max-w-[140px]!" />}
      {kinds.length > 1 && <Select label="Kind" value={kind} options={all("Every kind", kinds.map((k) => ({ id: k, label: k })))} onChange={setKind} />}
    </>}>
      {rows.length > 0 && (
        <Table label="Every call" head={[...(mine ? [] : [{ name: "Who", className: "w-px" }]), { name: "What" }, { name: "Kind" }, { name: "Model" }, { name: "When", className: "text-right" }, { name: "Credits", className: "text-right" }]}>
          {rows.map((c) => (
            <tr key={c.id} className={trClass}>
              {!mine && <td className={tdClass}>{c.person ? <span title={c.person.name} className="block"><PersonPicture person={c.person} /><span className="sr-only">{c.person.name}</span></span> : <span title="The organization" className="block size-6 rounded-[7px] border border-dashed border-ring"><span className="sr-only">The organization</span></span>}</td>}
              <td className={`${tdClass} w-full max-w-0 py-1.5!`}><span className="block truncate font-medium">{c.site}</span>{c.subject && <span className="block truncate text-xs text-muted-foreground">{c.subjectKind ? `${c.subjectKind} · ` : ""}{c.subject}</span>}</td>
              <td className={`${tdClass} whitespace-nowrap`}><span className="flex items-center gap-1.5"><span aria-hidden className="size-2 shrink-0 rounded-[2px]" style={{ background: kindColor(c.kind) }} />{c.kind}</span></td>
              <td className={`${tdClass} max-w-[170px]`} title={c.model}><span className="flex min-w-0 items-center gap-1.5"><ModelMark model={{ id: c.model, name: short(c.model), provider: c.vendor }} /><span className="truncate">{short(c.model)}</span></span></td>
              <td className={`${tdClass} text-right whitespace-nowrap text-muted-foreground tabular-nums`}>{at(c.at)}</td>
              <td className={`${tdClass} text-right whitespace-nowrap tabular-nums`}>{c.credits !== null ? credits(c.credits) : <span className="text-muted-foreground">{NONE[c.state]}</span>}</td>
            </tr>
          ))}
        </Table>
      )}
      {paged.list && !rows.length && (needle || paged.list.cursor === null) && paged.list.error === undefined && <Empty>{needle ? "Nothing found" : "Nothing in these days"}</Empty>}
      <Rest of={paged} />
    </Section>
  );
}
