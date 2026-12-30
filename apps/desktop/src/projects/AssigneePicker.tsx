import { ChevronDown, Users } from "../icons";
import { fieldButton, Menu, type MenuItem } from "../kit";
import { cn } from "../lib";
import type { BoardPeople, Who } from "../types";
import { WhoMark } from "./WhoMark";

const GROUPS = [["users", "People"], ["mates", "Mates"], ["outside", "Agents"]] as const;
/** From here on a list is searched, not read. */
const MANY = 9;

/** Who does a card: a person, a mate or an outside agent. `compact`: the picture alone, for the line a card is typed in. */
export function AssigneePicker({ value, people, onChange, compact }: { value?: Who; people: BoardPeople; onChange: (who: Who | null) => void; compact?: boolean }) {
  const groups = GROUPS.map(([key, heading]) => ({ heading, all: people[key] })).filter((g) => g.all.length), count = groups.reduce((n, g) => n + g.all.length, 0);
  const items: MenuItem[] = [
    { label: "Nobody", checked: !value, onPick: () => { if (value) onChange(null); } },
    ...groups.flatMap(({ heading, all }): MenuItem[] => [{ heading }, ...all.map((who): MenuItem => {
      const checked = who.kind === value?.kind && who.id === value.id;
      return { label: who.name, icon: <WhoMark who={who} size={16} />, checked, onPick: () => { if (!checked) onChange(who); } };
    })]),
  ];
  return (
    <Menu label={value ? `Assigned to ${value.name}` : "Assign"} items={items} find={count >= MANY ? "Search" : undefined} align={compact ? "right" : "left"} as={compact ? undefined : "field"}
      className={compact ? undefined : cn(fieldButton, "h-7! px-2!")}
      trigger={compact ? (value ? <WhoMark who={value} size={18} /> : <Users size={14} />) : (
        <>{value && <WhoMark who={value} size={16} />}<span className={cn("truncate", !value && "text-muted-foreground")}>{value?.name ?? "Nobody"}</span><ChevronDown size={12} className="shrink-0 text-muted-foreground" /></>
      )} />
  );
}
