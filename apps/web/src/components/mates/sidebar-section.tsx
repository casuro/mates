/** The heading of one block of the mates sidebar (Mates, Channels). */
export function SidebarSectionLabel({ title }: { title: string }) {
  return (
    <div className="flex h-7 items-center px-2">
      <span className="text-xs font-medium text-sidebar-foreground/70">{title}</span>
    </div>
  );
}
