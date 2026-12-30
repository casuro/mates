"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import {
  CaretLeft,
  CaretRight,
  Check,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import {
  PLUGINS,
  PLUGIN_CATEGORIES,
  searchPlugins,
  pluginById,
  pluginStatus,
  type PluginCategory,
  type PluginDefinition,
  type PluginStatus,
} from "../../../convex/lib/matePlugins";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { MateAvatar } from "@/components/mates/mate-avatar";
import { avatarOf } from "@/lib/own-avatar";
import { TelegramLinkDialog } from "@/components/mates/telegram-link-dialog";

// The plugin browser: everything the owner's mates can be given, in one
// modal. The marketplace lists the catalog, featured first, then a section
// per category; a row says Add, or Added once it is. What is installed is
// managed on a second view behind the "N installed" button in the header:
// sign in, pick which mate answers in a chat app, remove. Adding is per
// owner, not per mate (convex/mates/plugins.ts) - an owner's mates already
// share a desktop and its logins.
//
// Search does not reshape the catalog. Results drop down in a panel under
// the field, grouped into plugins and the owner's mates, while the catalog
// stays where it was behind them. Enter on a row acts on it; Enter with
// nothing picked swaps the catalog for the full result list.

type Row = Doc<"matePlugins"> & { connected?: boolean; mateId?: Id<"mates"> };
type MateSummary = Pick<Doc<"mates">, "_id" | "name" | "shape">;

type Hit =
  | { kind: "plugin"; plugin: PluginDefinition }
  | { kind: "mate"; mate: MateSummary };

const DROPDOWN_LIMIT = 8;
/** Installed plugins shown before "Show all". */
const INSTALLED_PREVIEW = 6;

/** Where a sign-in to a plugin starts (api/mates/plugins/[pluginId]/connect). */
function connectUrl(pluginId: string, organizationId: string): string {
  return `/api/mates/plugins/${encodeURIComponent(pluginId)}/connect?organizationId=${encodeURIComponent(organizationId)}`;
}

export function PluginBrowser({
  organizationId,
  mates = [],
  open,
  onOpenChange,
}: {
  organizationId: Id<"organizations"> | null;
  mates?: MateSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const added = useQuery(
    api.mates.plugins.list,
    organizationId && open ? { organizationId } : "skip",
  );
  // Registered apps this deployment has no credentials for read Soon.
  const unconfiguredIds = useQuery(api.mates.plugins.unconfigured, open ? {} : "skip");
  const unconfigured = useMemo(() => new Set(unconfiguredIds ?? []), [unconfiguredIds]);
  const statusOf = useCallback(
    (plugin: PluginDefinition) => pluginStatus(plugin, unconfigured),
    [unconfigured],
  );
  const addPlugin = useMutation(api.mates.plugins.add);
  const removePlugin = useMutation(api.mates.plugins.remove);
  const setMate = useMutation(api.mates.pluginConnections.setMate);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState<string | null>(null);
  // Telegram is the one plugin that is wired end to end, and linking it is
  // a choice of mate rather than a row you tick.
  const [linkingTelegram, setLinkingTelegram] = useState(false);
  // The marketplace, or the installed view behind its header button.
  const [view, setView] = useState<"market" | "installed">("market");
  const [allInstalled, setAllInstalled] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // The dropdown reads a copy of the field that has settled for 200ms, so
  // it does not churn under every keystroke. Clearing is immediate.
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query), query.trim() ? 200 : 0);
    return () => clearTimeout(id);
  }, [query]);

  const byId = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of added ?? []) map.set(row.pluginId, row);
    return map;
  }, [added]);

  // What the owner has, in catalog order. A row left over from a plugin
  // this deployment cannot sign in to (Soon) is not an installation.
  const installed = useMemo(
    () => PLUGINS.filter((p) => byId.has(p.id) && statusOf(p) !== "soon"),
    [byId, statusOf],
  );

  const term = debounced.trim();
  const pluginHits = term ? searchPlugins(term) : [];
  const mateHits = term
    ? mates.filter((b) => b.name.toLowerCase().includes(term.toLowerCase()))
    : [];
  const hits: Hit[] = [
    ...pluginHits.slice(0, DROPDOWN_LIMIT).map(
      (plugin): Hit => ({ kind: "plugin", plugin }),
    ),
    ...mateHits.slice(0, DROPDOWN_LIMIT).map((mate): Hit => ({ kind: "mate", mate })),
  ];
  const dropdownOpen = term.length > 0 && !showAll;

  // Typing restarts the walk and reopens the dropdown; closing forgets it.
  const search = (next: string) => {
    setQuery(next);
    setShowAll(false);
    setActive(-1);
  };
  const setOpen = (next: boolean) => {
    if (!next) {
      search("");
      setView("market");
      setAllInstalled(false);
    }
    onOpenChange(next);
  };

  useEffect(() => {
    if (active < 0) return;
    panelRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const add = useCallback(
    async (plugin: PluginDefinition) => {
      if (!organizationId) return;
      if (plugin.id === "telegram") {
        setLinkingTelegram(true);
        return;
      }
      setBusy(plugin.id);
      try {
        await addPlugin({ organizationId, pluginId: plugin.id });
        if (plugin.signIn) {
          // Off to the product to sign in; the callback brings the owner
          // back here. A plugin that also has a skill works in the browser
          // without this, and gains the server's tools with it.
          window.location.assign(connectUrl(plugin.id, organizationId));
          return;
        }
        toast.success(
          statusOf(plugin) === "needs_auth"
            ? `${plugin.name} added - it needs your sign-in next`
            : `${plugin.name} added`,
        );
      } catch (e) {
        toast.error(
          e instanceof Error
            ? e.message.replace(/^.*Error: /, "")
            : "Could not add",
        );
      } finally {
        setBusy(null);
      }
    },
    [addPlugin, organizationId, setLinkingTelegram, statusOf],
  );

  const drop = useCallback(
    async (row: Row, name: string) => {
      // Telegram's state lives in the chat link, not in this row, so both
      // halves of the row lead to the dialog that owns it.
      if (row.pluginId === "telegram") {
        setLinkingTelegram(true);
        return;
      }
      setBusy(row.pluginId);
      try {
        await removePlugin({ pluginRowId: row._id });
        const revokeHint = pluginById(row.pluginId)?.oauthApp?.revokeHint;
        toast.success(`${name} removed`, revokeHint ? { description: revokeHint } : undefined);
      } catch (e) {
        toast.error(
          e instanceof Error
            ? e.message.replace(/^.*Error: /, "")
            : "Could not remove",
        );
      } finally {
        setBusy(null);
      }
    },
    [removePlugin, setLinkingTelegram],
  );

  // A chat app answers as one of the owner's mates, chosen on its row
  // (Telegram picks per chat, with its keyboard, instead).
  const pickMate = useCallback(
    async (plugin: PluginDefinition, mateId: Id<"mates">) => {
      if (!organizationId) return;
      try {
        await setMate({ organizationId, pluginId: plugin.id, mateId });
      } catch (e) {
        toast.error(e instanceof Error ? e.message.replace(/^.*Error: /, "") : "Could not pick a mate");
      }
    },
    [organizationId, setMate],
  );

  const pick = (hit: Hit) => {
    if (hit.kind === "mate") {
      onOpenChange(false);
      router.push(`/mates/${hit.mate._id}`);
      return;
    }
    const { plugin } = hit;
    if (byId.get(plugin.id) || statusOf(plugin) === "soon") {
      // Nothing to add; show it in place instead.
      setShowAll(true);
      setActive(-1);
      return;
    }
    void add(plugin);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i < hits.length - 1 ? i + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i > 0 ? i - 1 : hits.length - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = hits[active];
      if (hit) pick(hit);
      else {
        setShowAll(true);
        setActive(-1);
      }
    }
  };

  const catalog: { label: string; plugins: PluginDefinition[] }[] = showAll
    ? [
        {
          label: `${pluginHits.length} result${pluginHits.length === 1 ? "" : "s"} for "${term}"`,
          plugins: pluginHits,
        },
      ]
    : [
        { label: "Featured", plugins: PLUGINS.filter((p) => p.featured) },
        ...PLUGIN_CATEGORIES.map((category) => ({
          label: category.label,
          plugins: PLUGINS.filter(
            (p) => p.category === (category.id as PluginCategory),
          ),
        })),
      ];

  const searchField = (
    <div className="relative">
      <div className="flex min-w-0 items-center gap-2 rounded-full bg-casuro-muted px-3 py-1.5">
        <MagnifyingGlass className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search plugins"
          autoComplete="off"
          role="combobox"
          aria-expanded={dropdownOpen}
          aria-controls="plugin-search-results"
          aria-autocomplete="list"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-casuro-dark outline-none placeholder:text-muted-foreground"
        />
        {query && (
          <button
            type="button"
            onClick={() => search("")}
            className="shrink-0 cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-casuro-dark"
          >
            Clear
          </button>
        )}
      </div>

      <AnimatePresence>
        {dropdownOpen && (
          <motion.div
            ref={panelRef}
            key="dropdown"
            id="plugin-search-results"
            role="listbox"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className="absolute inset-x-0 top-full z-10 mt-1 max-h-[60vh] overflow-y-auto rounded-xl border bg-background shadow-lg"
          >
            {hits.length === 0 ? (
              <p className="px-3 py-5 text-center text-[12px] text-muted-foreground">
                Nothing matches &ldquo;{term}&rdquo;.
              </p>
            ) : (
              <div className="py-1.5">
                {pluginHits.length > 0 && (
                  <HitGroup label="Plugins">
                    {hits.map((hit, i) =>
                      hit.kind !== "plugin" ? null : (
                        <HitRow
                          key={hit.plugin.id}
                          index={i}
                          active={i === active}
                          onHover={() => setActive(i)}
                          onPick={() => pick(hit)}
                          icon={<PluginTile plugin={hit.plugin} size="sm" />}
                          label={hit.plugin.name}
                          trailing={
                            statusOf(hit.plugin) === "soon" ? (
                              <span className="text-[11px] text-muted-foreground">Soon</span>
                            ) : byId.get(hit.plugin.id) ? (
                              <span className="text-[11px] text-casuro-green">Added</span>
                            ) : (
                              <CaretRight className="size-3 text-muted-foreground" />
                            )
                          }
                        />
                      ),
                    )}
                  </HitGroup>
                )}
                {mateHits.length > 0 && (
                  <HitGroup label="Mates">
                    {hits.map((hit, i) =>
                      hit.kind !== "mate" ? null : (
                        <HitRow
                          key={hit.mate._id}
                          index={i}
                          active={i === active}
                          onHover={() => setActive(i)}
                          onPick={() => pick(hit)}
                          icon={
                            <MateAvatar name={hit.mate.name} shape={hit.mate.shape} avatar={avatarOf(hit.mate)} size={18} />
                          }
                          label={hit.mate.name}
                          trailing={
                            <span className="text-[11px] text-muted-foreground">Open</span>
                          }
                        />
                      ),
                    )}
                  </HitGroup>
                )}
              </div>
            )}
            <div className="flex items-center justify-between border-t px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>↑↓ to select</span>
              <span>↵ to show all results</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  const closeButton = (
    <button
      type="button"
      onClick={() => setOpen(false)}
      aria-label="Close"
      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-casuro-muted hover:text-casuro-dark"
    >
      <X className="size-3.5" />
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        // Two rows: the header (and the search bar on the marketplace),
        // then the body scrolling under it. A fixed height so nothing
        // moves when the dropdown opens, the results change or the view
        // switches. [&>button]:hidden drops DialogContent's own corner X,
        // which would sit on top of the one in the header.
        className="grid h-[80vh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-3xl [&>button]:hidden"
        // The first Escape clears a search in progress, or leaves the
        // installed view; the next one closes.
        onEscapeKeyDown={(e) => {
          if (view === "installed") {
            e.preventDefault();
            setView("market");
            return;
          }
          if (!query) return;
          e.preventDefault();
          search("");
        }}
      >
        {view === "market" ? (
          <div className="px-4 pt-3 pb-1">
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <DialogTitle className="text-[15px] font-semibold text-casuro-dark">Marketplace</DialogTitle>
              <div className="flex items-center gap-2">
                {installed.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setView("installed")}
                    className="group flex h-8 cursor-pointer items-center gap-2 rounded-full pr-1 pl-1.5 transition-colors hover:bg-casuro-muted"
                  >
                    {/* The first few installed marks, stacked like app icons. */}
                    <span className="flex items-center">
                      {installed.slice(0, 4).map((plugin, i) => (
                        <span
                          key={plugin.id}
                          className={`flex size-[22px] items-center justify-center rounded-[6px] border border-casuro-dark/8 bg-background ${i > 0 ? "-ml-1.5" : ""}`}
                        >
                          <PluginTile plugin={plugin} size="sm" />
                        </span>
                      ))}
                    </span>
                    <span className="text-[13px] text-muted-foreground group-hover:text-casuro-dark">
                      {installed.length} installed
                    </span>
                    <CaretRight className="size-3.5 text-muted-foreground" />
                  </button>
                )}
                {closeButton}
              </div>
            </div>
            {searchField}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 px-3 pt-3 pb-1">
            <button
              type="button"
              onClick={() => setView("market")}
              className="flex h-7 cursor-pointer items-center gap-1 px-1 text-[13px] text-muted-foreground transition-colors hover:text-casuro-dark"
            >
              <CaretLeft className="size-3.5" />
              Marketplace
            </button>
            <div className="flex items-center gap-3">
              <DialogTitle className="text-[13px] font-semibold text-casuro-dark">Manage plugins</DialogTitle>
              {closeButton}
            </div>
          </div>
        )}

        {/* The two views slide past each other, the installed one coming in from the right. */}
        <div className="relative min-h-0 overflow-hidden">
          <AnimatePresence initial={false} mode="popLayout">
            {view === "market" ? (
              <motion.div
                key="market"
                initial={{ x: -32, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: -32, opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="h-full overflow-y-auto px-4 py-3"
              >
                {catalog.map(({ label, plugins }) =>
                  plugins.length === 0 ? null : (
                    <section key={label} className="mb-5">
                      <h3 className="mb-2 text-[13px] font-semibold text-casuro-dark">{label}</h3>
                      <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
                        {plugins.map((plugin) => (
                          <PluginRow
                            key={plugin.id}
                            plugin={plugin}
                            status={statusOf(plugin)}
                            added={!!byId.get(plugin.id) && statusOf(plugin) !== "soon"}
                            busy={busy === plugin.id}
                            onAdd={() => void add(plugin)}
                          />
                        ))}
                      </div>
                    </section>
                  ),
                )}
                {showAll && pluginHits.length === 0 && (
                  <p className="py-8 text-center text-[13px] text-muted-foreground">
                    Nothing matches &ldquo;{term}&rdquo;.
                  </p>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="installed"
                initial={{ x: 32, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: 32, opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="h-full overflow-y-auto px-4 py-3"
              >
                <h3 className="mb-2 text-[13px] font-semibold text-casuro-dark">Installed</h3>
                {installed.length === 0 ? (
                  <p className="py-6 text-[13px] text-muted-foreground">Nothing installed yet.</p>
                ) : (
                  <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
                    {(allInstalled ? installed : installed.slice(0, INSTALLED_PREVIEW)).map((plugin) => {
                      const row = byId.get(plugin.id)!;
                      return (
                        <InstalledRow
                          key={plugin.id}
                          plugin={plugin}
                          row={row}
                          busy={busy === plugin.id}
                          onRemove={() => void drop(row, plugin.name)}
                          onSignIn={organizationId ? () => window.location.assign(connectUrl(plugin.id, organizationId)) : undefined}
                          mates={mates}
                          onPickMate={(mateId) => void pickMate(plugin, mateId)}
                        />
                      );
                    })}
                  </div>
                )}
                {installed.length > INSTALLED_PREVIEW && !allInstalled && (
                  <button
                    type="button"
                    onClick={() => setAllInstalled(true)}
                    className="mt-2 cursor-pointer px-2 text-[13px] text-muted-foreground hover:text-casuro-dark"
                  >
                    Show all {installed.length} plugins
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </DialogContent>

      {organizationId && (
        <TelegramLinkDialog
          organizationId={organizationId}
          open={linkingTelegram}
          onOpenChange={setLinkingTelegram}
        />
      )}
    </Dialog>
  );
}

function HitGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="px-1.5 pb-1">
      <div className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

function HitRow({
  index,
  active,
  icon,
  label,
  trailing,
  onHover,
  onPick,
}: {
  index: number;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  trailing: React.ReactNode;
  onHover: () => void;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      data-index={index}
      onMouseEnter={onHover}
      // Mouse down, not click: the input would blur first otherwise.
      onMouseDown={(e) => {
        e.preventDefault();
        onPick();
      }}
      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left ${
        active ? "bg-casuro-muted" : ""
      }`}
    >
      <span className="flex size-[18px] shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-casuro-dark">{label}</span>
      {trailing}
    </button>
  );
}

/** A catalog row: what it is, and Add, Added or Soon. Managing what is added happens on the installed view. */
function PluginRow({
  plugin,
  status,
  added,
  busy,
  onAdd,
}: {
  plugin: PluginDefinition;
  status: PluginStatus;
  added: boolean;
  busy: boolean;
  onAdd: () => void;
}) {
  const soon = status === "soon";
  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-casuro-muted/60">
      <PluginTile plugin={plugin} />
      <PluginName plugin={plugin} detail={plugin.blurb} />
      {added ? (
        <span className="flex h-7 shrink-0 items-center gap-1 px-2.5 text-[12px] font-medium text-casuro-green">
          <Check className="size-3" />
          Added
        </span>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={soon || busy}
          onClick={onAdd}
          className="h-7 shrink-0 rounded-full bg-casuro-muted px-3.5 text-[12px] font-medium text-casuro-dark shadow-none hover:bg-casuro-dark/10 disabled:opacity-60"
        >
          {soon ? "Soon" : "Add"}
        </Button>
      )}
    </div>
  );
}

/**
 * An installed plugin: its name, a note only when it still needs a
 * sign-in, and one Configure menu with what can be done about it: sign in
 * (again), which mate answers in a chat app, the product's permissions
 * page, remove.
 */
function InstalledRow({
  plugin,
  row,
  busy,
  onRemove,
  onSignIn,
  mates,
  onPickMate,
}: {
  plugin: PluginDefinition;
  row: Row;
  busy: boolean;
  onRemove: () => void;
  onSignIn?: () => void;
  mates: MateSummary[];
  onPickMate: (mateId: Id<"mates">) => void;
}) {
  // A product people reach the mate from, signed in to directly: the menu
  // says which mate answers there.
  const picksMate = !!plugin.channel && plugin.signIn === "app" && row.connected;
  const needsSignIn = !!plugin.signIn && !row.connected;
  const answering = picksMate ? mates.find((m) => m._id === (row.mateId ?? (mates.length === 1 ? mates[0]._id : undefined))) : undefined;
  return (
    <div className="flex items-center gap-3 px-2 py-2">
      <PluginTile plugin={plugin} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] leading-tight font-medium text-casuro-dark">{plugin.name}</div>
        {/* Only what needs doing is said; a working plugin says nothing. */}
        {needsSignIn && <div className="truncate text-[11px] leading-tight text-amber-700 dark:text-amber-300">Needs sign-in</div>}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            className="h-7 shrink-0 rounded-full bg-casuro-muted px-3.5 text-[12px] font-medium text-casuro-dark shadow-none hover:bg-casuro-dark/10"
          >
            Configure
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          {onSignIn && plugin.signIn && (
            <DropdownMenuItem onSelect={onSignIn}>{row.connected ? "Sign in again" : "Sign in"}</DropdownMenuItem>
          )}
          {picksMate && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">Answers in {plugin.name}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={answering?._id ?? ""} onValueChange={(id) => onPickMate(id as Id<"mates">)}>
                {mates.map((mate) => (
                  <DropdownMenuRadioItem key={mate._id} value={mate._id}>
                    {mate.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          )}
          {plugin.oauthApp?.permissionsUrl && (
            <DropdownMenuItem asChild>
              <a href={plugin.oauthApp.permissionsUrl} target="_blank" rel="noopener noreferrer">
                Review permissions
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onRemove} className="text-destructive focus:text-destructive">
            {plugin.id === "telegram" ? "Manage Telegram link" : "Remove"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Name over one line of detail, truncated, as every row shows it. */
function PluginName({ plugin, detail }: { plugin: PluginDefinition; detail: string }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="truncate text-[13px] leading-tight font-medium text-casuro-dark">{plugin.name}</div>
      <div className="truncate text-[11px] leading-tight text-muted-foreground">{detail}</div>
    </div>
  );
}

/**
 * The brand's own mark on a white tile, the way an app icon sits on a
 * home screen. Where we have no logo (Ashby, Lever), the initial stands in
 * on the brand's colour rather than leaving a hole. "sm" is the bare mark
 * for dropdown rows, where a tile would be heavier than the text.
 */
function PluginTile({
  plugin,
  size = "md",
}: {
  plugin: PluginDefinition;
  size?: "sm" | "md";
}) {
  if (size === "sm") {
    if (!plugin.logo) {
      return (
        <span
          className="flex size-[18px] items-center justify-center rounded-md text-[10px] font-semibold text-white"
          style={{ background: plugin.tint }}
        >
          {plugin.name[0]}
        </span>
      );
    }
    return plugin.logoOnTint ? (
      <span
        className="flex size-[18px] items-center justify-center rounded-md p-[3px]"
        style={{ background: plugin.tint }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={plugin.logo} alt="" className="size-full object-contain" />
      </span>
    ) : (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={plugin.logo} alt="" className="size-4 object-contain" />
    );
  }
  if (!plugin.logo) {
    return (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-lg"
        style={{ background: plugin.tint }}
      >
        <span className="text-xs font-semibold text-white">{plugin.name[0]}</span>
      </div>
    );
  }
  // A white mark (1Password, Resend) needs its brand colour behind it.
  const onTint = plugin.logoOnTint;
  return (
    <div
      className={`flex size-8 shrink-0 items-center justify-center rounded-lg p-1.5 ${onTint ? "" : "border border-casuro-dark/8 bg-background"}`}
      style={onTint ? { background: plugin.tint } : undefined}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={plugin.logo} alt="" className="size-full object-contain" />
    </div>
  );
}
