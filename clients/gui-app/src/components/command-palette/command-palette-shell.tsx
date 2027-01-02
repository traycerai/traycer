import { ArchivedPaletteResults } from "@/components/command-palette/archived-palette-results";
import {
  showsArchivedSearch,
  type ArchivedPaletteSearch,
} from "@/components/command-palette/use-archived-palette-search";
/**
 * Modal command palette (⌘K). Presentational shell - dialog, input, grouped
 * list, sub-page stack, dispatch wiring. Items + context come in as props so
 * callers pick which sources participate:
 *
 *   - `CommandPalette` (prod) feeds items from every registered source.
 *   - `CommandPaletteTestShell` skips sources needing host or query providers.
 *
 * The cmdk view/sub-page machinery is shared with the inline in-pane opener via
 * `palette-cmdk.tsx`; this file owns only the modal chrome + the global root
 * (pinned / recents / scope buckets). The opener lives inline in empty panes
 * (`pane-opener.tsx`), not in this modal.
 *
 * Scope narrowing comes from the leading prefix character of the query
 * (`>`, `#`, `@`, `?`). The input shows the raw query with the prefix visible;
 * a custom cmdk filter strips the prefix before substring matching.
 */
import { toast } from "sonner";
import { LIST_FULL } from "@/lib/persist/device-preference-lists";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TaskPickerTime } from "@/components/epics/task-picker-time";
import { PaletteItemRow } from "@/components/command-palette/palette-item-row";
import { PinToggle } from "@/components/command-palette/pin-toggle";
import { useBrowserHostCommandGuard } from "./use-browser-host-command-guard";
import { SubpageView } from "@/components/command-palette/palette-cmdk";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import {
  buildCmdkValue,
  handlePalettePageNavigation,
  paletteFilter,
  usePaletteController,
  usePaletteScrollReset,
} from "@/components/command-palette/palette-cmdk-controller";
import {
  bucketItems,
  buildPinnedBucket,
  buildRecentsBucket,
  filterByScope,
  type CommandGroupBucket,
} from "@/lib/commands/grouping";
import { parseScopePrefix } from "@/lib/commands/scopes";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import type {
  CommandContext,
  CommandItem as CommandItemShape,
  CommandScope,
} from "@/lib/commands/types";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import {
  COMMAND_PALETTE_LIMITS,
  COMMAND_PALETTE_PERSIST_KEY,
  useCommandPaletteStore,
} from "@/stores/command-palette/command-palette-store";

const PIN_LIMIT_MESSAGE = `Not pinned: ${COMMAND_PALETTE_LIMITS.pinned} commands are already pinned.`;
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

const PLACEHOLDER_HINT = "Search commands…";

export interface PaletteRootListProps {
  readonly ctx: CommandContext;
  readonly effectiveQuery: string;
  readonly effectiveScope: CommandScope | null;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly recentIds: ReadonlyArray<string>;
  readonly onSelect: (item: CommandItemShape) => void;
  readonly onTogglePin: (itemId: string) => void;
}

export interface CommandPaletteShellProps {
  readonly ctx: CommandContext;
  /**
   * Root command list. The shell mounts it only inside the OPEN dialog content
   * (Radix unmounts content while closed), so the command sources it subscribes
   * to - canvas tabs, keybindings, host, history - don't run and can't
   * re-render the app behind a closed palette. Prod and test inject different
   * source sets via this seam.
   */
  readonly RootList: ComponentType<PaletteRootListProps>;
}

export function CommandPaletteShell(props: CommandPaletteShellProps) {
  const { ctx, RootList } = props;
  const browserHostGuard = useBrowserHostCommandGuard("palette");

  const open = useCommandPaletteStore((state) => state.open);
  const query = useCommandPaletteStore((state) => state.query);
  const recentIds = useCommandPaletteStore((state) => state.recentIds);
  const pinnedIds = useCommandPaletteStore((state) => state.pinnedIds);
  const setOpen = useCommandPaletteStore((state) => state.setOpen);
  const setQuery = useCommandPaletteStore((state) => state.setQuery);
  const recordUse = useCommandPaletteStore((state) => state.recordUse);
  const togglePinInStore = useCommandPaletteStore((state) => state.togglePin);
  const togglePin = useCallback(
    (id: string): boolean => {
      const toggled = togglePinInStore(id);
      if (!toggled) toast(PIN_LIMIT_MESSAGE);
      return toggled;
    },
    [togglePinInStore],
  );
  // Another window took the last pin slot first: main refused this one.
  useEffect(
    () =>
      preferenceStorage.subscribeRefusals(
        COMMAND_PALETTE_PERSIST_KEY,
        (operation, reason) => {
          if (
            reason === LIST_FULL &&
            operation.kind === "list-add" &&
            operation.list === "palette-pins"
          )
            toast(PIN_LIMIT_MESSAGE);
        },
      ),
    [],
  );

  const parsedPrefix = parseScopePrefix(query);
  const effectiveScope: CommandScope | null = parsedPrefix?.scope ?? null;
  const effectiveQuery = parsedPrefix?.restQuery ?? query;

  const resetQuery = useCallback(() => setQuery(""), [setQuery]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const { activeSubpage, runItem, popSubpage, resetStack } =
    usePaletteController({ ctx, resetQuery, recordUse, close });

  useEffect(() => {
    if (!open && activeSubpage !== null) resetStack();
  }, [open, activeSubpage, resetStack]);

  // Typing re-filters the list; `handleQueryChange` snaps back to the top so the
  // auto-selected first match stays in view instead of cmdk's scroll landing
  // off-target.
  const { listRef, handleQueryChange } = usePaletteScrollReset(setQuery);
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      handlePalettePageNavigation(event, listRef);
    },
    [listRef],
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next)
        Analytics.getInstance().track(
          AnalyticsEvent.CommandPaletteOpened,
          null,
        );
      setOpen(next);
    },
    [setOpen],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        layout="banded"
        // Anchored high; the height cap is the primitive's safe-viewport cap
        // less that anchor, so the list ends above the bottom inset.
        className="top-[15vh] flex max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-15vh)] w-full max-w-[min(90vw,40rem,var(--safe-area-width))] translate-y-0 flex-col overflow-hidden sm:max-w-[min(90vw,40rem,var(--safe-area-width))]"
        showCloseButton={false}
        // Radix's document-level Esc listener can't be reached via React
        // propagation; `onEscapeKeyDown` + `preventDefault` is the first-party
        // hook for popping a sub-page instead of closing the dialog.
        onEscapeKeyDown={(event) => {
          if (activeSubpage !== null) {
            event.preventDefault();
            popSubpage();
          }
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Command Palette</DialogTitle>
          <DialogDescription>Search for a command to run.</DialogDescription>
        </DialogHeader>
        <Command
          {...browserHostGuard.handlers}
          className="min-h-0"
          filter={paletteFilter}
          label="Search commands"
          onKeyDown={handleKeyDown}
        >
          <PaletteQueryProvider value={query}>
            <CommandInput
              value={query}
              onValueChange={handleQueryChange}
              placeholder={
                activeSubpage !== null ? activeSubpage.title : PLACEHOLDER_HINT
              }
              aria-label="Search commands"
            />
            <CommandList
              ref={listRef}
              className="max-h-[60vh] min-h-0"
              data-testid="command-palette-list"
            >
              {activeSubpage !== null ? (
                <SubpageView
                  key={activeSubpage.id}
                  subpage={activeSubpage}
                  ctx={ctx}
                  onSelect={runItem}
                />
              ) : (
                <RootList
                  ctx={ctx}
                  effectiveQuery={effectiveQuery}
                  effectiveScope={effectiveScope}
                  pinnedIds={pinnedIds}
                  recentIds={recentIds}
                  onSelect={runItem}
                  onTogglePin={togglePin}
                />
              )}
            </CommandList>
          </PaletteQueryProvider>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Root view (global palette)
// ---------------------------------------------------------------------------

export interface RootViewProps extends PaletteRootListProps {
  readonly archivedSearch?: ArchivedPaletteSearch;
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly loading: boolean;
}

export function RootView(props: RootViewProps) {
  const {
    items,
    loading,
    archivedSearch,
    effectiveQuery,
    effectiveScope,
    pinnedIds,
    recentIds,
    onSelect,
    onTogglePin,
  } = props;

  const scopedItems = useMemo(
    () => filterByScope(items, effectiveScope),
    [items, effectiveScope],
  );
  const defaultBuckets = useMemo(() => bucketItems(scopedItems), [scopedItems]);
  // The main bots lead the list and show only there: one that is pinned or
  // recent is not repeated in those groups.
  const belowMainBots = useMemo(
    () => scopedItems.filter((item) => item.group !== "mainBots"),
    [scopedItems],
  );
  const pinned = useMemo(
    () => buildPinnedBucket(pinnedIds, belowMainBots),
    [pinnedIds, belowMainBots],
  );
  const recents = useMemo(
    () => buildRecentsBucket(recentIds, belowMainBots),
    [recentIds, belowMainBots],
  );

  const pinnedIdSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const recentIdSet = useMemo(() => new Set(recentIds), [recentIds]);
  const showRecents = effectiveQuery.trim().length === 0;

  const orderedBuckets = useMemo<ReadonlyArray<CommandGroupBucket>>(() => {
    const hidden = new Set<string>();
    pinnedIdSet.forEach((id) => hidden.add(id));
    if (showRecents) recentIdSet.forEach((id) => hidden.add(id));
    const trimmed = defaultBuckets.flatMap((bucket): CommandGroupBucket[] => {
      if (bucket.id === "mainBots") return [];
      const items = bucket.items.filter((item) => !hidden.has(item.id));
      return items.length > 0 ? [{ ...bucket, items }] : [];
    });
    const buckets: Array<CommandGroupBucket> = [];
    const mainBots = defaultBuckets.find((bucket) => bucket.id === "mainBots");
    if (mainBots !== undefined) buckets.push(mainBots);
    if (pinned !== null) buckets.push(pinned);
    if (showRecents && recents !== null) buckets.push(recents);
    const ordered = [...buckets, ...trimmed];
    if (showRecents) return ordered;
    // Best match first, ACROSS groups ("layout" means the layout doors,
    // not a task titled with it). cmdk 1.1.1 means to reorder groups by score
    // but looks each one up by its generated id against a `data-value` that
    // holds the heading, so it never finds one and the default order stands.
    const bestScore = (bucket: CommandGroupBucket): number =>
      Math.max(
        ...bucket.items.map((item) =>
          paletteFilter(buildCmdkValue(item), effectiveQuery, [
            ...item.keywords,
          ]),
        ),
      );
    return ordered
      .map((bucket) => ({ bucket, score: bestScore(bucket) }))
      .toSorted((a, b) => b.score - a.score)
      .map(({ bucket }) => bucket);
  }, [
    defaultBuckets,
    pinned,
    recents,
    pinnedIdSet,
    recentIdSet,
    showRecents,
    effectiveQuery,
  ]);

  return (
    <>
      {(loading && items.length === 0) ||
      showsArchivedSearch(archivedSearch) ? null : (
        <CommandEmpty>No commands match.</CommandEmpty>
      )}
      {orderedBuckets.map((bucket, index) => (
        <GroupBlock
          key={bucket.id}
          bucket={bucket}
          onSelect={onSelect}
          onTogglePin={onTogglePin}
          pinnedIdSet={pinnedIdSet}
          withLeadingSeparator={index > 0}
        />
      ))}
      {archivedSearch === undefined ? null : (
        <ArchivedPaletteResults search={archivedSearch} onSelect={onSelect} />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Group renderer
// ---------------------------------------------------------------------------

interface GroupBlockProps {
  readonly bucket: CommandGroupBucket;
  readonly onSelect: (item: CommandItemShape) => void;
  readonly onTogglePin: (itemId: string) => void;
  readonly pinnedIdSet: ReadonlySet<string>;
  readonly withLeadingSeparator: boolean;
}

function GroupBlock(props: GroupBlockProps) {
  const groupId = useId();
  const { bucket, onSelect, onTogglePin, pinnedIdSet, withLeadingSeparator } =
    props;
  return (
    <>
      {withLeadingSeparator ? <CommandSeparator /> : null}
      <CommandGroup heading={bucket.label}>
        {bucket.items.map((item) => (
          <PaletteItemRow
            key={item.id}
            value={buildCmdkValue(item)}
            aria-label={
              item.taskActivityAtMs === undefined ? undefined : item.label
            }
            aria-describedby={
              item.taskActivityAtMs === undefined
                ? undefined
                : `${groupId}-${item.id}`
            }
            keywords={[...item.keywords]}
            disabled={item.disabled === true}
            onSelect={() => onSelect(item)}
          >
            {item.botMark !== undefined ? (
              <ResolvedTaskChatMarkIcon
                mark={{
                  kind: "bot",
                  chatId: item.botMark.chatId,
                  appearance: item.botMark.appearance,
                }}
                taskId={item.botMark.taskId}
                className="size-4"
                fallback={null}
              />
            ) : null}
            <span className="truncate">{item.label}</span>
            <PinToggle
              itemId={item.id}
              pinned={pinnedIdSet.has(item.id)}
              onToggle={() => onTogglePin(item.id)}
            />
            {item.taskActivityAtMs === undefined ? null : (
              <TaskPickerTime
                at={item.taskActivityAtMs}
                id={`${groupId}-${item.id}`}
              />
            )}
            {item.hint !== undefined ? (
              // At most half the row, truncating, so a long team name never
              // pushes the label it qualifies out of a narrow palette.
              <span
                data-slot="command-item-hint"
                className="ml-auto max-w-1/2 min-w-0 truncate text-ui-xs text-muted-foreground"
              >
                {item.hint}
              </span>
            ) : null}
            {item.shortcut !== null ? (
              <CommandShortcut>
                {formatChordForDisplay(item.shortcut)}
              </CommandShortcut>
            ) : null}
          </PaletteItemRow>
        ))}
      </CommandGroup>
    </>
  );
}
