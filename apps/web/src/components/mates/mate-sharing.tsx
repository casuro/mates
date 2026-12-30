"use client";

import { useState } from "react";
import { SHARING_LEVEL_LABEL } from "@/lib/mate-chat/channels";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import Image from "next/image";
import { CaretDown, Check, Lock, X } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import { canonicalScope, mostRestrictive, scopeName, type Audience, type Level, type Scope } from "../../../convex/lib/mateChannels";
import { pluginById } from "../../../convex/lib/matePlugins";
import { ABILITIES, abilitySays, decisionAt, decisionSentence, inOwnerVoice } from "../../../convex/lib/mateAbilities";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// A mate's visibility: whether people in the
// org can find it, what they find (what it helps with, its skills), and
// what it tells them when they ask. Everything saves as it changes.
// "When others ask" is the org_member audience; a channel of only you and
// your mates shares everything, as it is your own data.

// The levels and audiences by one name in a channel's lines and in Admin >
// Mates, so they read the same from either side.
export const LEVEL_LABEL: Record<Level, string> = SHARING_LEVEL_LABEL;

export const AUDIENCE_LABEL: Record<Audience, string> = { owner: "With its owner", org_member: "With others in the org" };

type Choice = { level: Level; title: string; hint: string };

/**
 * What each choice means, in the owner's words, per scope: the calendar
 * and Gmail have middle levels of their own; any other plugin is hidden,
 * asked about each time, or everything.
 */
function choicesFor(scope: Scope): Choice[] {
  const name = scopeName(scope);
  switch (canonicalScope(scope)) {
    case "google-calendar":
      return [
        { level: "none", title: "Hidden", hint: "Nothing about your calendar" },
        { level: "free_busy", title: "Busy times", hint: "When you are busy, no details" },
        { level: "summary", title: "Titles", hint: "Event names and times" },
        { level: "full", title: "Everything", hint: "Names, times, people and places" },
        { level: "ask_owner", title: "Ask me", hint: "You approve each request" },
      ];
    case "gmail":
      return [
        { level: "none", title: "Hidden", hint: "Nothing from your email" },
        { level: "ask_owner", title: "Ask me", hint: "You approve each request" },
        { level: "summary", title: "Headlines", hint: "Subjects, senders and dates, never the text" },
        { level: "full", title: "Everything", hint: "What it can read in your email" },
      ];
    default:
      return [
        { level: "none", title: "Hidden", hint: `Nothing from your ${name}` },
        { level: "ask_owner", title: "Ask me", hint: "You approve each request" },
        { level: "full", title: "Everything", hint: `Any of its ${name} tools, and what they return` },
      ];
  }
}

/** What one level of one scope means, in the owner's words, as the sharing settings put it. */
export function levelMeaning(scope: Scope, level: Level): { title: string; hint: string } {
  return choicesFor(scope).find((choice) => choice.level === level) ?? { title: LEVEL_LABEL[level], hint: "" };
}

/** A plugin's mark, from the catalog. */
function ScopeIcon({ scope }: { scope: Scope }) {
  const logo = pluginById(canonicalScope(scope))?.logo;
  return logo ? <Image src={logo} alt="" width={16} height={16} className="size-4 shrink-0" /> : <span className="size-4 shrink-0 rounded-full bg-casuro-muted" />;
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message.replace(/^.*Error: /, "").replace(/\s*Called by client$/, "") : fallback;
}

export function MateSharing({ mate }: { mate: Doc<"mates"> }) {
  return (
    <div className="space-y-5">
      <Findable mate={mate} />
      <TakesRequests mate={mate} />
      <Sharing mate={mate} />
    </div>
  );
}

const RECEIVING = [
  { value: "auto", label: "The mate I used last" },
  { value: "always", label: "Always this mate" },
  { value: "never", label: "Never this mate" },
] as const;
type Receiving = (typeof RECEIVING)[number]["value"];

/** Which of the owner's mates answers when a colleague's mate asks for them. */
function TakesRequests({ mate }: { mate: Doc<"mates"> }) {
  const receiving = useQuery(api.mates.requests.receiving, { mateId: mate._id });
  const setReceiving = useMutation(api.mates.requests.setReceiving);
  const [saving, setSaving] = useState(false);
  if (!receiving) return null;
  const change = async (mode: Receiving) => {
    setSaving(true);
    try {
      await setReceiving({ mateId: mate._id, mode });
    } catch (e) {
      toast.error(message(e, "Could not change that"));
    } finally {
      setSaving(false);
    }
  };
  const now = receiving.now;
  return (
    <div className="rounded-2xl border border-casuro-dark/10">
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <Label htmlFor="mate-takes-requests" className="text-sm font-medium text-casuro-dark">
            Requests for you
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {!now
              ? "No mate takes them: colleagues' mates cannot ask yours"
              : now.mateId === mate._id
                ? `${mate.name} answers when a colleague's mate asks for you`
                : `${now.name} takes them right now${now.pinned ? "" : ", as the mate you used last"}`}
          </p>
        </div>
        <Select value={receiving.mode} disabled={saving} onValueChange={(mode) => void change(mode as Receiving)}>
          <SelectTrigger id="mate-takes-requests" className="h-8 w-[190px] shrink-0 rounded-full text-xs shadow-none">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end" className="rounded-xl">
            {RECEIVING.map((option) => (
              <SelectItem key={option.value} value={option.value} className="rounded-lg text-xs">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function Findable({ mate }: { mate: Doc<"mates"> }) {
  const locked = useQuery(api.mates.directory.discoveryLocked, { organizationId: mate.organizationId });
  const setDiscoverable = useMutation(api.mates.directory.setDiscoverable);
  const [saving, setSaving] = useState(false);
  const findable = (mate.discoverable ?? "owner") === "org" && locked !== true;
  const toggle = async (on: boolean) => {
    setSaving(true);
    try {
      await setDiscoverable({ mateId: mate._id, discoverable: on ? "org" : "owner" });
    } catch (e) {
      toast.error(message(e, "Could not change that"));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rounded-2xl border border-casuro-dark/10">
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <Label htmlFor="mate-findable" className="text-sm font-medium text-casuro-dark">
            Findable by your org
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {locked ? (
              <span className="inline-flex items-center gap-1">
                <Lock weight="fill" className="size-3" /> Turned off for everyone by an admin
              </span>
            ) : findable ? (
              "People and their mates can bring it into a channel"
            ) : (
              "Only you and your mates can reach it"
            )}
          </p>
        </div>
        <Switch id="mate-findable" checked={findable} disabled={saving || locked !== false} onCheckedChange={(on) => void toggle(on)} />
      </div>
      {findable && (
        <div className="border-t border-casuro-dark/8 px-4 py-3">
          <Card mate={mate} />
        </div>
      )}
    </div>
  );
}

/** A skill id from its name: lowercase letters, digits and dashes, unique on the card. */
function skillId(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 56) || "skill";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

type Skill = NonNullable<Doc<"mates">["skills"]>[number];

// What people find: what it helps with, and its skills as chips they
// search by. Saved as each changes; a skill's name is also its tag.
function Card({ mate }: { mate: Doc<"mates"> }) {
  const setCard = useMutation(api.mates.directory.setCard);
  const [description, setDescription] = useState(mate.description ?? "");
  const [draft, setDraft] = useState("");
  const skills = mate.skills ?? [];

  const save = async (next: { description?: string; skills?: Skill[] }) => {
    try {
      await setCard({ mateId: mate._id, description: (next.description ?? description).trim(), skills: next.skills ?? skills });
    } catch (e) {
      toast.error(message(e, "Could not save"));
    }
  };

  const add = () => {
    const name = draft.trim().replace(/,$/, "").trim();
    setDraft("");
    if (!name || skills.some((s) => s.name.toLowerCase() === name.toLowerCase()) || skills.length >= 20) return;
    const id = skillId(name, new Set(skills.map((s) => s.id.toLowerCase())));
    void save({ skills: [...skills, { id, name: name.slice(0, 80), tags: [name.toLowerCase().slice(0, 32)] }] });
  };

  return (
    <div className="space-y-3">
      <Textarea
        aria-label="What it helps with"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        onBlur={() => {
          if (description.trim() !== (mate.description ?? "").trim()) void save({ description });
        }}
        placeholder="What it helps with, e.g. Books meetings and knows when I am free"
        rows={2}
        maxLength={500}
        className="min-h-0 resize-none rounded-xl text-sm leading-relaxed"
      />
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-xl border border-input px-2 py-1.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
        {skills.map((skill) => (
          <span key={skill.id} className="flex items-center gap-1 rounded-full bg-casuro-muted py-1 pr-1 pl-2.5 text-xs text-casuro-dark">
            {skill.name}
            <button
              type="button"
              onClick={() => void save({ skills: skills.filter((s) => s.id !== skill.id) })}
              aria-label={`Remove ${skill.name}`}
              className="flex size-4 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-casuro-dark"
            >
              <X className="size-2.5" weight="bold" />
            </button>
          </span>
        ))}
        <Input
          aria-label="Add a skill"
          value={draft}
          onChange={(e) => (e.target.value.endsWith(",") ? (setDraft(e.target.value), add()) : setDraft(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            } else if (e.key === "Backspace" && !draft && skills.length > 0) {
              void save({ skills: skills.slice(0, -1) });
            }
          }}
          onBlur={add}
          placeholder={skills.length ? "Add a skill" : "Skills, e.g. Scheduling (press Enter)"}
          className="h-7 min-w-32 flex-1 border-0 px-1 text-sm shadow-none focus-visible:ring-0"
        />
      </div>
    </div>
  );
}

// What it tells others in the org who ask (the org_member audience), one
// row per kind of data. A choice above the admin's limit is locked.
function Sharing({ mate }: { mate: Doc<"mates"> }) {
  const mine = useQuery(api.mates.policy.mine, { organizationId: mate.organizationId });
  const setPolicy = useMutation(api.mates.policy.setPolicy);
  const [saving, setSaving] = useState<Scope | null>(null);
  const entries = mine?.mates.find((m) => m.mateId === mate._id)?.entries;

  const choose = async (scope: Scope, level: Level) => {
    setSaving(scope);
    try {
      await setPolicy({ organizationId: mate.organizationId, mateId: mate._id, scope, audience: "org_member", level });
    } catch (e) {
      toast.error(message(e, "Could not change that"));
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className="space-y-2">
      <h3 className="px-1 text-sm font-medium text-casuro-dark">When others ask</h3>
      {!entries ? (
        <Skeleton className="h-36 w-full rounded-2xl" />
      ) : (mine?.scopes.length ?? 0) === 0 ? (
        <p className="rounded-2xl border border-casuro-dark/10 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          Nothing to share yet: add a plugin to this mate and it shows here, asked about each time until you choose otherwise.
        </p>
      ) : (
        <ul className="divide-y divide-casuro-dark/8 rounded-2xl border border-casuro-dark/10">
          {(mine?.scopes ?? []).map((scope) => {
            const entry = entries.find((e) => e.scope === scope && e.audience === "org_member");
            if (!entry) return null;
            const choices = choicesFor(scope);
            const current = choices.find((c) => c.level === entry.effective) ?? choices[0];
            // What the choice lets each of the mate's abilities do here, in the owner's words.
            const abilities = ABILITIES.filter((ability) => ability.scope === scope);
            return (
              <li key={scope} className="px-4 py-2.5">
                <div className="flex items-center gap-3">
                <ScopeIcon scope={scope} />
                <span className="min-w-0 flex-1 text-sm text-casuro-dark">{scopeName(scope)}</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={saving === scope}
                      aria-label={`${scopeName(scope)}: ${current.title}`}
                      className="-mr-3 flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium text-casuro-dark transition-colors hover:bg-casuro-muted disabled:opacity-60"
                    >
                      {current.title}
                      <CaretDown className="size-3 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64 rounded-2xl p-1.5">
                    {choices.map((choice) => {
                      const allowed = !entry.floor || mostRestrictive(entry.floor, choice.level) === choice.level;
                      const active = choice.level === entry.effective;
                      return (
                        <DropdownMenuItem
                          key={choice.level}
                          disabled={!allowed}
                          onSelect={() => !active && void choose(scope, choice.level)}
                          className="items-start gap-2.5 rounded-lg py-2"
                        >
                          <span className="flex size-4 shrink-0 items-center justify-center pt-0.5">
                            {active ? <Check className="size-3.5" weight="bold" /> : !allowed ? <Lock className="size-3" /> : null}
                          </span>
                          <span className="flex min-w-0 flex-col leading-tight">
                            <span className="text-sm text-casuro-dark">{choice.title}</span>
                            <span className="text-[11px] text-muted-foreground">{allowed ? choice.hint : "Above your admin's limit"}</span>
                          </span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
                </div>
                <ul className="mt-1 space-y-0.5 pl-7 text-[11px] leading-snug text-muted-foreground">
                  {abilities.map((ability) => (
                    <li key={ability.id}>
                      <span className="text-casuro-dark/80">{inOwnerVoice(abilitySays(ability, "{owner}")).replace(/^./, (c) => c.toUpperCase())}</span>
                      {": "}
                      {inOwnerVoice(decisionSentence(decisionAt(ability, entry.effective), "{owner}"))}
                    </li>
                  ))}
                  {/* Its tools as they are: everything, or asked about each time. */}
                  <li>
                    <span className="text-casuro-dark/80">{abilities.length > 0 ? "Its other tools" : "Its tools"}</span>
                    {": "}
                    {entry.effective === "full"
                      ? "can run and share what they return"
                      : entry.effective === "none"
                        ? `nothing from your ${scopeName(scope)} here`
                        : "need your approval each time"}
                  </li>
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
