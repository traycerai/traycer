/**
 * Modal command palette (⌘K). Presentational shell - dialog, input, grouped
 * list, sub-page stack, dispatch wiring. Items + context come in as props so
 * callers pick which sources participate:
 *
 *   - `CommandPalette` (prod) feeds items from every registered source.
 *   - `CommandPaletteTestShell` skips React-backed sources so palette tests
 *     don't need a full host + query provider stack.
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
import { useCommandState } from "cmdk";
import { Layers } from "lucide-react";
import { toast } from "sonner";
import { LIST_FULL } from "@/lib/persist/device-preference-lists";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandList,
  CommandNoMatch,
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
import { PaletteItemRow } from "@/components/command-palette/palette-item-row";
import { PinToggle } from "@/components/command-palette/pin-toggle";
import { useBrowserHostCommandGuard } from "./use-browser-host-command-guard";
import { SubpageView } from "@/components/command-palette/palette-cmdk";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import {
  buildCmdkValue,
  handlePalettePageNavigation,
  paletteFilter,
  rankScore,
  subpageSearchHint,
  usePaletteController,
  usePaletteScrollReset,
} from "@/components/command-palette/palette-cmdk-controller";
import {
  bucketItems,
  buildMissingPinsBucket,
  buildPinnedBucket,
  buildRecentsBucket,
  filterByScope,
  resolveSavedRows,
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
import { isPickerBackKey } from "@/lib/keybindings/picker-back-key";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  COMMAND_PALETTE_LIMITS,
  COMMAND_PALETTE_PERSIST_KEY,
  useCommandPaletteStore,
} from "@/stores/command-palette/command-palette-store";

const PIN_LIMIT_MESSAGE = `Not pinned: ${COMMAND_PALETTE_LIMITS.pinned} commands are already pinned.`;
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { MatchedText } from "@/components/matched-text";
import { PaletteBackButton } from "@/components/command-palette/palette-back-button";

const PLACEHOLDER_HINT = "Search commands…";

/**
 * Props the shell hands to the injected root-list component. The shell renders
 * `RootList` ONLY inside the open dialog content, so whatever command sources it
 * subscribes to run only while the palette is open.
 */
export interface PaletteRootListProps {
  readonly ctx: CommandContext;
  readonly effectiveQuery: string;
  readonly effectiveScope: CommandScope | null;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly recentIds: ReadonlyArray<string>;
  /** A pin was refused for lack of room since the palette opened. */
  readonly pinBlocked: boolean;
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
  const [pinBlocked, setPinBlocked] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setPinBlocked(false);
  }
  const refusePin = useCallback(() => {
    toast(PIN_LIMIT_MESSAGE);
    setPinBlocked(true);
  }, []);
  const togglePin = useCallback(
    (id: string): void => {
      if (!togglePinInStore(id)) refusePin();
    },
    [refusePin, togglePinInStore],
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
            refusePin();
        },
      ),
    [refusePin],
  );

  const parsedPrefix = parseScopePrefix(query);
  const effectiveScope: CommandScope | null = parsedPrefix?.scope ?? null;
  const effectiveQuery = parsedPrefix?.restQuery ?? query;

  const resetQuery = useCallback(() => setQuery(""), [setQuery]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const { activeSubpage, runItem, popSubpage, resetStack } =
    usePaletteController({ ctx, resetQuery, recordUse, close });

  const inputRef = useRef<HTMLInputElement>(null);
  const handleBack = useCallback(() => {
    popSubpage();
    if (!isCoarsePointer()) inputRef.current?.focus({ preventScroll: true });
  }, [popSubpage]);

  // Typing re-filters the list; `handleQueryChange` snaps back to the top so the
  // auto-selected first match stays in view instead of cmdk's scroll landing
  // off-target.
  const { listRef, handleQueryChange } = usePaletteScrollReset(setQuery);
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (activeSubpage !== null && isPickerBackKey(event.nativeEvent)) {
        event.preventDefault();
        handleBack();
        return;
      }
      handlePalettePageNavigation(event, listRef);
    },
    [activeSubpage, handleBack, listRef],
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) resetStack();
      else
        Analytics.getInstance().track(
          AnalyticsEvent.CommandPaletteOpened,
          null,
        );
      setOpen(next);
    },
    [setOpen, resetStack],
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
            handleBack();
          }
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Command palette</DialogTitle>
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
              asHeader
              ref={inputRef}
              value={query}
              onValueChange={handleQueryChange}
              placeholder={
                activeSubpage === null
                  ? PLACEHOLDER_HINT
                  : subpageSearchHint(activeSubpage)
              }
              leading={
                activeSubpage === null ? undefined : (
                  <PaletteBackButton onBack={handleBack} />
                )
              }
              aria-label="Search commands"
            />
            <CommandList
              ref={listRef}
              className="mb-1 max-h-[63vh] min-h-0"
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
                  pinBlocked={pinBlocked}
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
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly loading: boolean;
}

export function RootView(props: RootViewProps) {
  const {
    items,
    loading,
    effectiveQuery,
    effectiveScope,
    pinnedIds,
    recentIds,
    pinBlocked,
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
  // Against every row, not the scoped ones: a prefix hides a pin's row
  // without making the pin missing.
  const { savedIdsByRowId, missingIds } = useMemo(
    () => resolveSavedRows(pinnedIds, items),
    [pinnedIds, items],
  );
  const pinned = useMemo(
    () => buildPinnedBucket([...savedIdsByRowId.keys()], belowMainBots),
    [savedIdsByRowId, belowMainBots],
  );
  // A missing pin still holds a slot, and the main process counts it too. Its
  // row shows from the first pin it blocks, so a pin that only belongs to
  // another task or composer is not listed everywhere else.
  const missingPins = useMemo(
    () => (pinBlocked ? buildMissingPinsBucket(missingIds) : null),
    [pinBlocked, missingIds],
  );
  const handleTogglePin = (rowId: string): void => {
    const savedIds = savedIdsByRowId.get(rowId);
    if (savedIds !== undefined) {
      savedIds.forEach((id) => onTogglePin(id));
      return;
    }
    if (
      !missingIds.includes(rowId) &&
      pinnedIds.length >= COMMAND_PALETTE_LIMITS.pinned
    ) {
      // A row pinned under both its ids needs only one of them.
      [...savedIdsByRowId.values()]
        .flatMap((ids) => ids.slice(1))
        .forEach((id) => onTogglePin(id));
    }
    onTogglePin(rowId);
  };
  const recents = useMemo(
    () => buildRecentsBucket(recentIds, belowMainBots),
    [recentIds, belowMainBots],
  );

  const pinnedIdSet = useMemo(
    () => new Set([...savedIdsByRowId.keys(), ...missingIds]),
    [savedIdsByRowId, missingIds],
  );
  const recentIdSet = useMemo(
    () => new Set(recents?.items.map((item) => item.id)),
    [recents],
  );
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
    if (missingPins !== null) buckets.push(missingPins);
    if (showRecents && recents !== null) buckets.push(recents);
    const ordered = [...buckets, ...trimmed];
    if (showRecents) return ordered;
    // Best match first, ACROSS groups ("layout" means the layout doors,
    // not a task titled with it). cmdk 1.1.1 means to reorder groups by score
    // but looks each one up by its generated id against a `data-value` that
    // holds the heading, so it never finds one and the default order stands.
    // Rows are ranked here too: cmdk moves their nodes as it ranks them and
    // never moves them back, so an order it alone knew would outlive the search.
    return ordered
      .map((bucket) => {
        const ranked = bucket.items
          .map((item) => ({
            item,
            score: rankScore(
              { value: buildCmdkValue(item), keywords: item.keywords },
              effectiveQuery,
            ),
          }))
          .toSorted((a, b) => b.score - a.score);
        return {
          bucket: { ...bucket, items: ranked.map(({ item }) => item) },
          score: ranked[0].score,
        };
      })
      .toSorted((a, b) => b.score - a.score)
      .map(({ bucket }) => bucket);
  }, [
    defaultBuckets,
    pinned,
    missingPins,
    recents,
    pinnedIdSet,
    recentIdSet,
    showRecents,
    effectiveQuery,
  ]);

  return (
    <>
      {loading && items.length === 0 ? null : (
        <CommandNoMatch things="commands" empty={null} />
      )}
      {orderedBuckets.map((bucket, index) => (
        <GroupBlock
          key={bucket.id}
          bucket={bucket}
          onSelect={
            bucket.id === "missingPins"
              ? (item) => handleTogglePin(item.id)
              : onSelect
          }
          onTogglePin={handleTogglePin}
          pinnedIdSet={pinnedIdSet}
          withLeadingSeparator={index > 0}
        />
      ))}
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
  const { bucket, onSelect, onTogglePin, pinnedIdSet, withLeadingSeparator } =
    props;
  const search = useCommandState((state) => state.search);
  const query = parseScopePrefix(search)?.restQuery ?? search;
  return (
    <>
      {withLeadingSeparator ? <CommandSeparator /> : null}
      <CommandGroup
        heading={bucket.label}
        // A search for the command to pin would filter out the way to make room.
        forceMount={bucket.id === "missingPins"}
      >
        {bucket.items.map((item) => (
          <PaletteItemRow
            key={item.id}
            value={buildCmdkValue(item)}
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
                className="size-4"
                fallback={null}
              />
            ) : null}
            {item.group === "epics" ? (
              <Layers className="size-4 text-muted-foreground" aria-hidden />
            ) : null}
            <span className="min-w-0 flex-1 truncate">
              <MatchedText text={item.label} query={query} part={null} />
            </span>
            {item.hint !== undefined ? (
              // At most half the row, truncating, so a long team name never
              // pushes the label it qualifies out of a narrow palette.
              <span
                data-slot="command-item-hint"
                className="max-w-1/2 min-w-0 truncate text-ui-xs text-muted-foreground"
              >
                {item.hint}
              </span>
            ) : null}
            <PinToggle
              itemId={item.id}
              pinned={pinnedIdSet.has(item.id)}
              onToggle={() => onTogglePin(item.id)}
            />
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
