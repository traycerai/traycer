/**
 * Shared cmdk list views used by BOTH the modal command palette
 * (`command-palette-shell.tsx`) and the inline in-pane opener
 * (`components/epic-canvas/canvas/pane-opener.tsx`): the sub-page view and the
 * opener root/search views. Non-component helpers (filter, row value,
 * controller hook) live in `palette-cmdk-controller.ts`.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useCommandState } from "cmdk";
import {
  Bot,
  BotMessageSquare,
  Building2,
  ChevronRight,
  Files,
  Folder,
  FolderOpen,
  FolderTree,
  GitBranch,
  Globe2,
  MessageSquare,
  Plus,
  Search,
  Smartphone,
  Terminal,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { Badge } from "@/components/ui/badge";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { TreeChevron, TreeChevronSpacer } from "@/components/ui/tree-chevron";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { EpicArtifactIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import {
  STATUS_DOT_CLASSES,
  STATUS_LABELS,
  computeArtifactNodeStatusDot,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { cn } from "@/lib/utils";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { GitStatusBadge } from "@/components/epic-canvas/git-diff/git-status-badge";
import { statusBadgeStyle } from "@/lib/git/status-icon";
import {
  useOpenerFileTreeExpandedPaths,
  useOpenerFileTreeStore,
} from "@/stores/file-tree/opener-file-tree-store";
import { CommandEmpty, CommandGroup } from "@/components/ui/command";
import { PaletteItemRow } from "@/components/command-palette/palette-item-row";
import {
  buildCmdkValue,
  rankRows,
  rankScore,
  type RankHaystack,
} from "@/components/command-palette/palette-cmdk-controller";
import {
  openerFilterQuery,
  useOpenerRows,
  type OpenerRows,
} from "@/components/command-palette/opener-rows";
import { usePaletteLiveQuery } from "@/lib/commands/palette-query-context";
import { OPENER_ROOT_GROUPS } from "@/lib/commands/sources/open.source";
import { openerChatSliceOf } from "@/lib/commands/sources/open/agents-subpage";
import {
  OpenerChatPartitionProvider,
  useOpenerChatSearchServed,
  useOpenerRootChatHits,
  useSharedOpenerChatPartition,
  type OpenerChatSlice,
} from "@/lib/commands/sources/open/chats-subpage";
import type {
  CommandContext,
  CommandItem as CommandItemShape,
  CommandSubpage,
  OpenerChatRowMeta,
} from "@/lib/commands/types";

const OPENER_ROOT_ICONS: Readonly<Record<string, LucideIcon>> = {
  "open:category:bots": Bot,
  "open:category:threads": ThreadGlyph,
  "open:category:agents": BotMessageSquare,
  "open:comm-graph": Building2,
  "open:category:files": FolderTree,
  "open:category:diff": GitBranch,
  "open:category:artifacts": Files,
  "open:deleted-artifacts": Trash2,
  "open:category:terminals": Terminal,
  "open:category:browser": Globe2,
  "open:category:search": Search,
  "open:category:simulators": Smartphone,
};

const MOVED_CHAT_SUBPAGE_IDS: ReadonlySet<string> = new Set([
  "open:bots",
  "open:threads",
  "open:agents",
]);

/**
 * Renders a sub-page row label. File/diff openers use the workspace-relative
 * path as the label (so duplicate basenames like a dozen `index.ts` are
 * distinguishable); we dim the directory and keep the basename at full
 * emphasis. Labels without a separator (every other sub-page) render plain, so
 * this is a no-op for them.
 */
function SubpageItemLabel({ label }: { label: string }) {
  const slash = label.lastIndexOf("/");
  // The directory dimming is a file-path convention; a URL label (the
  // Browser sub-page's "Open https://…" leaf) has slashes that are not
  // directories, and a bare origin would otherwise dim entirely.
  if (slash === -1 || label.includes("://")) {
    return <span className="truncate">{label}</span>;
  }
  return (
    <span className="flex min-w-0 items-baseline">
      <span className="truncate text-muted-foreground">
        {label.slice(0, slash + 1)}
      </span>
      <span className="shrink-0">{label.slice(slash + 1)}</span>
    </span>
  );
}

function AgentTreeIndent(props: {
  readonly depth: number;
  readonly children: ReactNode;
}) {
  if (props.depth === 0) return props.children;
  return (
    <span className="flex min-w-0 flex-1 border-l border-border/60 pl-3">
      <AgentTreeIndent depth={props.depth - 1}>
        {props.children}
      </AgentTreeIndent>
    </span>
  );
}

function treeDescendantKeywords(
  items: ReadonlyArray<CommandItemShape>,
  getRow: (
    item: CommandItemShape,
  ) =>
    | { readonly nodeId: string; readonly ancestorIds: ReadonlyArray<string> }
    | undefined,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const keywords = new Map<string, string[]>();
  for (const item of items) {
    const row = getRow(item);
    if (row === undefined) continue;
    const searchable = [item.label, ...item.keywords];
    for (const ancestorId of row.ancestorIds) {
      const existing = keywords.get(ancestorId) ?? [];
      existing.push(...searchable);
      keywords.set(ancestorId, existing);
    }
  }
  return keywords;
}

function chatRowAccessibleName(
  item: CommandItemShape,
  meta: OpenerChatRowMeta,
  deepPath: ReadonlyArray<string> | null,
  showArchivedQualifier: boolean,
): string {
  const base =
    deepPath === null ? item.label : [...deepPath, item.label].join(" → ");
  const parts: string[] = [base];
  if (meta.ownerLabel !== null) parts.push(meta.ownerLabel);
  if (item.hostBadge !== undefined) parts.push(item.hostBadge);
  if (meta.parentBot !== null) parts.push(meta.parentBot.label);
  if (meta.kind === "legacy-chat") parts.push("Chat");
  if (showArchivedQualifier && meta.archived) parts.push("Archived");
  if (meta.activity === "turn") parts.push("Working");
  if (meta.activity === "background") parts.push("Working in background");
  return parts.join(" · ");
}

function OpenerChatActivityMark(props: {
  readonly itemId: string;
  readonly activity: OpenerChatRowMeta["activity"];
}) {
  if (props.activity === "turn") {
    return (
      <TooltipWrapper
        label="Working"
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <span
          className="inline-flex size-3.5 shrink-0 items-center justify-center text-primary"
          role="status"
          aria-label="Working"
        >
          <AgentSpinningDots
            className="size-3.5"
            testId={`agent-opener-running-${props.itemId}`}
            variant="dots2"
          />
        </span>
      </TooltipWrapper>
    );
  }
  if (props.activity === "background") {
    return (
      <TooltipWrapper
        label="Working in background"
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <span
          className="inline-flex size-3.5 shrink-0 items-center justify-center"
          role="status"
          aria-label="Working in background"
        >
          <StatusGlyph
            status="background"
            className="size-3.5"
            testId={`agent-opener-background-${props.itemId}`}
            label={null}
          />
        </span>
      </TooltipWrapper>
    );
  }
  return null;
}

function OpenerChatIdentityMark(props: { readonly meta: OpenerChatRowMeta }) {
  const { meta } = props;
  if (meta.kind === "bot") {
    return (
      <BotMascot
        chatId={meta.chatId}
        appearance={meta.appearance}
        taskId={meta.taskId}
        size="xs"
      />
    );
  }
  if (meta.kind === "thread") {
    return (
      <ThreadMark className="size-4 group-data-[selected=true]/command-item:text-foreground" />
    );
  }
  if (meta.kind === "worker") {
    return (
      <WorkerMark className="size-4 group-data-[selected=true]/command-item:text-foreground" />
    );
  }
  return (
    <MessageSquare
      aria-hidden
      className="size-4 shrink-0 text-muted-foreground group-data-[selected=true]/command-item:text-foreground"
    />
  );
}

function chatRowSecondaryLine(
  item: CommandItemShape,
  meta: OpenerChatRowMeta,
  showArchivedQualifier: boolean,
): string {
  const rightSlotOccupied =
    meta.kind === "thread" || meta.kind === "legacy-chat";
  const parts: string[] = [];
  if (meta.ownerLabel !== null) parts.push(meta.ownerLabel);
  if (rightSlotOccupied && item.hostBadge !== undefined) {
    parts.push(item.hostBadge);
  }
  if (showArchivedQualifier && meta.archived) parts.push("Archived");
  return parts.join(" · ");
}

function OpenerHostBadge({ children }: { readonly children: string }) {
  return (
    <TooltipWrapper
      label={children}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="ml-auto flex max-w-[42%] min-w-0 shrink items-center">
        <Badge
          variant="muted"
          className="max-w-full min-w-0 shrink border-border/70 bg-background/60"
        >
          <span className="min-w-0 truncate">{children}</span>
        </Badge>
      </span>
    </TooltipWrapper>
  );
}

function OpenerChatRowTrailing(props: {
  readonly item: CommandItemShape;
  readonly meta: OpenerChatRowMeta;
}) {
  const { item, meta } = props;
  if (meta.kind === "thread" && meta.parentBot !== null) {
    return (
      <TooltipWrapper
        label={meta.parentBot.label}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="ml-auto flex max-w-[42%] min-w-0 shrink items-center gap-1.5 text-ui-xs text-muted-foreground">
          {meta.parentBot.botChatId !== null ? (
            <BotMascot
              chatId={meta.parentBot.botChatId}
              appearance={meta.parentBot.appearance}
              taskId={meta.taskId}
              size="xs"
            />
          ) : null}
          <span className="min-w-0 truncate">{meta.parentBot.label}</span>
        </span>
      </TooltipWrapper>
    );
  }
  if (meta.kind === "legacy-chat") {
    return (
      <span className="ml-auto shrink-0 text-ui-xs text-muted-foreground">
        Chat
      </span>
    );
  }
  if (item.hostBadge !== undefined) {
    return <OpenerHostBadge>{item.hostBadge}</OpenerHostBadge>;
  }
  return null;
}

function OpenerChatRowContent(props: {
  readonly item: CommandItemShape;
  readonly meta: OpenerChatRowMeta;
  readonly deepPath: ReadonlyArray<string> | null;
  readonly showArchivedQualifier: boolean;
}) {
  const { item, meta, deepPath, showArchivedQualifier } = props;
  const secondaryLine = chatRowSecondaryLine(item, meta, showArchivedQualifier);

  return (
    <>
      <OpenerChatActivityMark itemId={item.id} activity={meta.activity} />
      <OpenerChatIdentityMark meta={meta} />
      <span className="flex min-w-0 flex-1 flex-col">
        {deepPath !== null ? (
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="max-w-[50%] min-w-0 shrink-0 truncate text-muted-foreground">
              {deepPath.join(" → ")} →
            </span>
            <TooltipWrapper
              label={item.label}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <span className="min-w-0 truncate">{item.label}</span>
            </TooltipWrapper>
          </span>
        ) : (
          <TooltipWrapper
            label={item.label}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span className="min-w-0 truncate">{item.label}</span>
          </TooltipWrapper>
        )}
        {secondaryLine.length > 0 ? (
          <TooltipWrapper
            label={secondaryLine}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
              {secondaryLine}
            </span>
          </TooltipWrapper>
        ) : null}
      </span>
      <OpenerChatRowTrailing item={item} meta={meta} />
    </>
  );
}

function OpenerCreateBotRowContent(props: {
  readonly label: string;
  readonly deepPath: ReadonlyArray<string> | null;
}) {
  return (
    <>
      <Plus
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground group-data-[selected=true]/command-item:text-foreground"
      />
      {props.deepPath !== null ? (
        <DeepPathLabel path={props.deepPath} label={props.label} />
      ) : (
        <span className="min-w-0 truncate">{props.label}</span>
      )}
    </>
  );
}

function OpenerEmptyStatusMessage(props: { readonly label: string }) {
  return (
    <p
      role="status"
      className="px-2 py-6 text-center text-ui-sm text-muted-foreground"
    >
      {props.label}
    </p>
  );
}

/**
 * A filtered chat page with no matching row. A read that is still loading or
 * has failed keeps its notice: "No matches" waits for the read to settle.
 */
function FilteredEmptyState(props: {
  readonly statusItem: CommandItemShape | undefined;
}) {
  const { statusItem } = props;
  if (statusItem !== undefined && statusItem.statusNotice !== "empty") {
    return <OpenerEmptyStatusMessage label={statusItem.label} />;
  }
  return <CommandEmpty>No matches</CommandEmpty>;
}

/**
 * A row's cmdk value: in the pane opener, which owns selection, the item's id,
 * so the selection stays on a row whose title or parent changes; elsewhere the
 * id and label that cmdk's filter matches.
 */
function rowValue(
  openerRows: OpenerRows | null,
  item: CommandItemShape,
): string {
  return openerRows === null ? buildCmdkValue(item) : item.id;
}

function itemHaystack(item: CommandItemShape): RankHaystack {
  return {
    value: buildCmdkValue(item),
    keywords: item.keywords,
    matchedFor: item.matchedFor ?? null,
  };
}

/**
 * Whether a view shows its flat results list. The opener decides by its own
 * query; elsewhere the live query switches the layout on the same render that
 * cmdk's search catches up with one effect later.
 */
function useFlatResults(openerRows: OpenerRows | null): boolean {
  const liveQuery = usePaletteLiveQuery();
  const cmdkSearch = useCommandState((state) => state.search);
  if (openerRows !== null) return openerFilterQuery(openerRows) !== null;
  return liveQuery.trim().length > 0 || cmdkSearch.trim().length > 0;
}

/** `rows` ranked by the opener's query, or unchanged when it is not filtering. */
function rankForOpener<T>(
  openerRows: OpenerRows | null,
  rows: ReadonlyArray<T>,
  haystack: (row: T) => RankHaystack,
): ReadonlyArray<T> {
  const query = openerFilterQuery(openerRows);
  return query === null ? rows : rankRows(rows, query, haystack);
}

/**
 * A chat page's items on a host that answers its title searches: its actions,
 * its chat rows as the host or the held list gives them, the row that loads
 * more, and its notice.
 */
interface ServedChatPageParts {
  /** Ranked by the query while one is typed, as every other palette row is. */
  readonly actions: ReadonlyArray<CommandItemShape>;
  /** Every chat row, in the order the page lists them. */
  readonly chats: ReadonlyArray<CommandItemShape>;
  readonly active: ReadonlyArray<CommandItemShape>;
  readonly archived: ReadonlyArray<CommandItemShape>;
  readonly continuation: ReadonlyArray<CommandItemShape>;
  readonly statusItem: CommandItemShape | undefined;
  /** The row under the notice of a failed search that asks it again. */
  readonly retry: ReadonlyArray<CommandItemShape>;
}

function servedChatPageParts(
  items: ReadonlyArray<CommandItemShape>,
  query: string,
): ServedChatPageParts {
  const chats = items.filter((item) => item.openerChatRow !== undefined);
  const actions = items.filter(
    (item) =>
      item.openerChatRow === undefined &&
      item.statusNotice === undefined &&
      item.searchContinuation === undefined &&
      item.searchRetry === undefined,
  );
  return {
    actions:
      query.length === 0 ? actions : rankRows(actions, query, itemHaystack),
    chats,
    active: chats.filter((item) => item.openerChatRow?.archived !== true),
    archived: chats.filter((item) => item.openerChatRow?.archived === true),
    continuation: items.filter((item) => item.searchContinuation !== undefined),
    statusItem: items.find((item) => item.statusNotice !== undefined),
    retry: items.filter((item) => item.searchRetry === true),
  };
}

/**
 * The row that loads a search's next page, with a spinner while it loads, or
 * that asks a failed search again.
 */
function SearchContinuationRow(props: {
  readonly item: CommandItemShape;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { item, onSelect } = props;
  const openerRows = useOpenerRows();
  const loading = item.searchContinuation === "loading";
  return (
    <PaletteItemRow
      value={rowValue(openerRows, item)}
      keywords={[]}
      disabled={item.disabled === true}
      aria-busy={loading ? true : undefined}
      onSelect={() => onSelect(item)}
    >
      <SubpageItemLabel label={item.label} />
      {loading ? (
        <AgentSpinningDots
          className="ml-auto size-3.5"
          tone="muted"
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </PaletteItemRow>
  );
}

/**
 * A chat page on a host that answers its title searches. Typed text shows the
 * ranked actions, then the host's matches in its order, flat; no text shows the
 * held rows as today, then the archived rows a page at a time. "No matches"
 * waits until the host's answer is whole.
 */
function ServedChatPageBody(props: {
  readonly heading: string;
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
  readonly renderChats: (
    list: ReadonlyArray<CommandItemShape>,
    showArchivedQualifier: boolean,
  ) => ReactNode;
  readonly renderAction: (item: CommandItemShape) => ReactNode;
}) {
  const query = usePaletteLiveQuery().trim();
  const { actions, chats, active, archived, continuation, statusItem, retry } =
    servedChatPageParts(props.items, query);
  const more = continuation.map((item) => (
    <SearchContinuationRow
      key={item.id}
      item={item}
      onSelect={props.onSelect}
    />
  ));
  const again = <SearchRetryGroup items={retry} onSelect={props.onSelect} />;
  if (query.length > 0) {
    const shown = actions.length + chats.length;
    return (
      <>
        {shown + continuation.length > 0 ? (
          <CommandGroup>
            {actions.map((item) => props.renderAction(item))}
            {props.renderChats(chats, true)}
            {more}
          </CommandGroup>
        ) : null}
        {statusItem === undefined ||
        (statusItem.statusNotice === "empty" && shown > 0) ? null : (
          <FilteredEmptyState statusItem={statusItem} />
        )}
        {again}
      </>
    );
  }
  return (
    <>
      {actions.length + active.length > 0 ? (
        <CommandGroup heading={props.heading}>
          {actions.map((item) => props.renderAction(item))}
          {props.renderChats(active, false)}
        </CommandGroup>
      ) : (
        <div className="px-2 py-1.5 text-ui-xs font-medium text-muted-foreground">
          {props.heading}
        </div>
      )}
      {archived.length + continuation.length > 0 ? (
        <CommandGroup heading="Archived" className="mt-2">
          {props.renderChats(archived, false)}
          {more}
        </CommandGroup>
      ) : null}
      {statusItem !== undefined ? (
        <OpenerEmptyStatusMessage label={statusItem.label} />
      ) : null}
      {again}
    </>
  );
}

/** The rows under a failed search's notice that ask it again, if any. */
function SearchRetryGroup(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  return props.items.length === 0 ? null : (
    <CommandGroup>
      {props.items.map((item) => (
        <SearchContinuationRow
          key={item.id}
          item={item}
          onSelect={props.onSelect}
        />
      ))}
    </CommandGroup>
  );
}

function OpenerChatSubpageView(props: {
  readonly heading: string;
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
  /** The task whose host may answer this page's title searches. */
  readonly epicId: string | null;
}) {
  const openerRows = useOpenerRows();
  const filtering = useFlatResults(openerRows);
  const served = useOpenerChatSearchServed(props.epicId);
  const statusItem = props.items.find(
    (item) => item.statusNotice !== undefined,
  );
  const selectable = props.items.filter(
    (item) => item.statusNotice === undefined,
  );
  const activeItems = selectable.filter(
    (item) => item.openerChatRow?.archived !== true,
  );
  const archivedItems = selectable.filter(
    (item) => item.openerChatRow?.archived === true,
  );

  const renderRow = (
    item: CommandItemShape,
    showArchivedQualifier: boolean,
  ): ReactNode => {
    const meta = item.openerChatRow;
    if (meta !== undefined) {
      return (
        <PaletteItemRow
          key={item.id}
          value={rowValue(openerRows, item)}
          keywords={[...item.keywords]}
          aria-label={chatRowAccessibleName(
            item,
            meta,
            null,
            showArchivedQualifier,
          )}
          disabled={item.disabled === true}
          onSelect={() => props.onSelect(item)}
        >
          <OpenerChatRowContent
            item={item}
            meta={meta}
            deepPath={null}
            showArchivedQualifier={showArchivedQualifier}
          />
        </PaletteItemRow>
      );
    }
    return (
      <PaletteItemRow
        key={item.id}
        value={rowValue(openerRows, item)}
        keywords={[...item.keywords]}
        disabled={item.disabled === true}
        onSelect={() => props.onSelect(item)}
      >
        {item.id === "open:chats:new" ? (
          <OpenerCreateBotRowContent label={item.label} deepPath={null} />
        ) : (
          <SubpageItemLabel label={item.label} />
        )}
        {item.hostBadge !== undefined ? (
          <OpenerHostBadge>{item.hostBadge}</OpenerHostBadge>
        ) : null}
        {item.statusBadge !== undefined ? (
          <RowStatusBadge>{item.statusBadge}</RowStatusBadge>
        ) : null}
      </PaletteItemRow>
    );
  };

  if (served) {
    return (
      <ServedChatPageBody
        heading={props.heading}
        items={props.items}
        onSelect={props.onSelect}
        renderChats={(list, showArchivedQualifier) =>
          list.map((item) => renderRow(item, showArchivedQualifier))
        }
        renderAction={(item) => renderRow(item, false)}
      />
    );
  }

  if (filtering) {
    const results = rankForOpener(
      openerRows,
      [...activeItems, ...archivedItems],
      itemHaystack,
    );
    return (
      <>
        {results.length > 0 ? (
          <CommandGroup>
            {results.map((item) => renderRow(item, true))}
          </CommandGroup>
        ) : null}
        <FilteredEmptyState statusItem={statusItem} />
      </>
    );
  }

  if (activeItems.length === 0 && archivedItems.length === 0) {
    return (
      <>
        <div className="px-2 py-1.5 text-ui-xs font-medium text-muted-foreground">
          {props.heading}
        </div>
        {statusItem !== undefined ? (
          <OpenerEmptyStatusMessage label={statusItem.label} />
        ) : null}
      </>
    );
  }

  return (
    <>
      {activeItems.length > 0 ? (
        <CommandGroup heading={props.heading}>
          {activeItems.map((item) => renderRow(item, false))}
        </CommandGroup>
      ) : null}
      {statusItem !== undefined ? (
        <OpenerEmptyStatusMessage label={statusItem.label} />
      ) : null}
      {archivedItems.length > 0 ? (
        <CommandGroup
          heading="Archived"
          className={activeItems.length > 0 ? "mt-2" : undefined}
        >
          {archivedItems.map((item) => renderRow(item, false))}
        </CommandGroup>
      ) : null}
    </>
  );
}

function AgentTreeItemLabel(props: {
  readonly item: CommandItemShape;
  readonly expanded: boolean;
  readonly onToggle: ((event: MouseEvent<HTMLSpanElement>) => void) | undefined;
  readonly showArchivedQualifier: boolean;
}) {
  const row = props.item.agentTreeRow;
  const meta = props.item.openerChatRow;
  if (row === undefined) return <SubpageItemLabel label={props.item.label} />;
  if (meta !== undefined) {
    return (
      <AgentTreeIndent depth={row.depth}>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {row.hasChildren ? (
            <TreeChevron expanded={props.expanded} onToggle={props.onToggle} />
          ) : (
            <TreeChevronSpacer />
          )}
          <OpenerChatRowContent
            item={props.item}
            meta={meta}
            deepPath={null}
            showArchivedQualifier={props.showArchivedQualifier}
          />
        </span>
      </AgentTreeIndent>
    );
  }
  return (
    <AgentTreeIndent depth={row.depth}>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {row.hasChildren ? (
          <TreeChevron expanded={props.expanded} onToggle={props.onToggle} />
        ) : (
          <TreeChevronSpacer />
        )}
        <OpenerChatActivityMark
          itemId={props.item.id}
          activity={row.activity}
        />
        <WorkerMark className="size-4 group-data-[selected=true]/command-item:text-foreground" />
        <SubpageItemLabel label={props.item.label} />
        {props.item.hostBadge !== undefined ? (
          <OpenerHostBadge>{props.item.hostBadge}</OpenerHostBadge>
        ) : null}
      </span>
    </AgentTreeIndent>
  );
}

function AgentSubpageView(props: {
  readonly heading: string;
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
  /** The task whose host may answer this page's title searches. */
  readonly epicId: string | null;
}) {
  // Expansion belongs to this picker instance. It deliberately does not use
  // the sidebar expansion store: collapsing here must not rearrange the user's
  // persistent left-panel tree (and vice versa).
  const [userExpandedIds, setUserExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [userCollapsedIds, setUserCollapsedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const openerRows = useOpenerRows();
  const filtering = useFlatResults(openerRows);
  const served = useOpenerChatSearchServed(props.epicId);
  const ownerMarkerRef = useRef<HTMLSpanElement>(null);
  const statusItem = props.items.find(
    (item) => item.statusNotice !== undefined,
  );
  const selectable = props.items.filter(
    (item) => item.statusNotice === undefined,
  );
  const isExpanded = (row: NonNullable<CommandItemShape["agentTreeRow"]>) =>
    !userCollapsedIds.has(row.nodeId) &&
    (row.depth === 0 || userExpandedIds.has(row.nodeId));
  const setRowExpanded = (
    row: NonNullable<CommandItemShape["agentTreeRow"]>,
    expanded: boolean,
  ) => {
    setUserExpandedIds((ids) => {
      const next = new Set(ids);
      if (expanded) next.add(row.nodeId);
      else next.delete(row.nodeId);
      return next;
    });
    setUserCollapsedIds((ids) => {
      const next = new Set(ids);
      if (expanded) next.delete(row.nodeId);
      else next.add(row.nodeId);
      return next;
    });
  };
  const rowByNodeId = new Map(
    selectable.flatMap((item) =>
      item.agentTreeRow === undefined
        ? []
        : [[item.agentTreeRow.nodeId, item.agentTreeRow] as const],
    ),
  );
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const ownerRoot = ownerMarkerRef.current?.closest("[cmdk-root]");
      if (
        !(event.target instanceof Element) ||
        ownerRoot === null ||
        ownerRoot === undefined ||
        event.target.closest("[cmdk-root]") !== ownerRoot
      ) {
        return;
      }
      // Read at the key press rather than subscribed: a subscription would
      // re-render every row of this page on each selection move.
      const selectedValue = ownerRoot
        .querySelector('[cmdk-item=""][aria-selected="true"]')
        ?.getAttribute("data-value");
      const item = selectable.find(
        (candidate) => rowValue(openerRows, candidate) === selectedValue,
      );
      const row = item?.agentTreeRow;
      if (row?.hasChildren !== true) return;
      const expanded = isExpanded(row);
      if (event.key === "ArrowRight" && !expanded) {
        event.preventDefault();
        event.stopPropagation();
        setRowExpanded(row, true);
      } else if (event.key === "ArrowLeft" && expanded) {
        event.preventDefault();
        event.stopPropagation();
        setRowExpanded(row, false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  });
  const descendantKeywords = treeDescendantKeywords(
    selectable,
    (item) => item.agentTreeRow,
  );
  const rowKeywords = (item: CommandItemShape): ReadonlyArray<string> => [
    ...item.keywords,
    ...(descendantKeywords.get(item.agentTreeRow?.nodeId ?? "") ?? []),
  ];
  const filterVisible = (
    list: ReadonlyArray<CommandItemShape>,
  ): ReadonlyArray<CommandItemShape> =>
    filtering
      ? list
      : list.filter(
          (item) =>
            item.agentTreeRow === undefined ||
            item.agentTreeRow.ancestorIds.every((id) => {
              const ancestor = rowByNodeId.get(id);
              return ancestor !== undefined && isExpanded(ancestor);
            }),
        );

  const renderRows = (
    list: ReadonlyArray<CommandItemShape>,
    showArchivedQualifier: boolean,
  ) =>
    filterVisible(list).map((item) => {
      const row = item.agentTreeRow;
      const meta = item.openerChatRow;
      const expanded = row !== undefined && isExpanded(row);
      return (
        <PaletteItemRow
          key={item.id}
          value={rowValue(openerRows, item)}
          keywords={[...rowKeywords(item)]}
          aria-label={
            meta !== undefined
              ? chatRowAccessibleName(item, meta, null, showArchivedQualifier)
              : undefined
          }
          disabled={item.disabled === true}
          onSelect={() => props.onSelect(item)}
        >
          <AgentTreeItemLabel
            item={item}
            expanded={expanded}
            showArchivedQualifier={showArchivedQualifier}
            onToggle={
              row?.hasChildren === true
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setRowExpanded(row, !expanded);
                  }
                : undefined
            }
          />
        </PaletteItemRow>
      );
    });

  const activeItems = selectable.filter(
    (item) => item.openerChatRow?.archived !== true,
  );
  const archivedItems = selectable.filter(
    (item) => item.openerChatRow?.archived === true,
  );

  if (served) {
    return (
      <>
        <span ref={ownerMarkerRef} className="hidden" />
        <ServedChatPageBody
          heading={props.heading}
          items={props.items}
          onSelect={props.onSelect}
          renderChats={renderRows}
          renderAction={(item) => renderRows([item], false)}
        />
      </>
    );
  }

  if (filtering) {
    const results = rankForOpener(
      openerRows,
      [...activeItems, ...archivedItems],
      (item) => ({
        value: buildCmdkValue(item),
        keywords: rowKeywords(item),
        matchedFor: item.matchedFor ?? null,
      }),
    );
    return (
      <>
        <span ref={ownerMarkerRef} className="hidden" />
        {results.length > 0 ? (
          <CommandGroup>{renderRows(results, true)}</CommandGroup>
        ) : null}
        <FilteredEmptyState statusItem={statusItem} />
      </>
    );
  }

  if (activeItems.length === 0 && archivedItems.length === 0) {
    return (
      <>
        <span ref={ownerMarkerRef} className="hidden" />
        <div className="px-2 py-1.5 text-ui-xs font-medium text-muted-foreground">
          {props.heading}
        </div>
        {statusItem !== undefined ? (
          <OpenerEmptyStatusMessage label={statusItem.label} />
        ) : null}
      </>
    );
  }

  return (
    <>
      <span ref={ownerMarkerRef} className="hidden" />
      {activeItems.length > 0 ? (
        <CommandGroup heading={props.heading}>
          {renderRows(activeItems, false)}
        </CommandGroup>
      ) : null}
      {archivedItems.length > 0 ? (
        <CommandGroup
          heading="Archived"
          className={activeItems.length > 0 ? "mt-2" : undefined}
        >
          {renderRows(archivedItems, false)}
        </CommandGroup>
      ) : null}
    </>
  );
}

function ArtifactTreeItemLabel(props: {
  readonly item: CommandItemShape;
  readonly expanded: boolean;
  readonly onToggle: ((event: MouseEvent<HTMLSpanElement>) => void) | undefined;
}) {
  const row = props.item.artifactTreeRow;
  if (row === undefined) return <SubpageItemLabel label={props.item.label} />;
  const showStatus = computeArtifactNodeStatusDot(row.kind, row.status);
  const statusLabel =
    row.status === null ? null : (STATUS_LABELS[row.status] ?? "Unknown");
  return (
    <AgentTreeIndent depth={row.depth}>
      <span className="flex min-w-0 items-center gap-2">
        {row.hasChildren ? (
          <TreeChevron expanded={props.expanded} onToggle={props.onToggle} />
        ) : (
          <TreeChevronSpacer />
        )}
        <EpicArtifactIcon
          epicId={row.epicId}
          artifactId={row.nodeId}
          kind={row.kind}
          className="size-3.5 shrink-0"
        />
        <SubpageItemLabel label={props.item.label} />
        {showStatus && row.status !== null ? (
          <TooltipWrapper
            label={statusLabel ?? "Unknown"}
            side="right"
            sideOffset={undefined}
            align={undefined}
          >
            <span
              aria-label={statusLabel ?? undefined}
              className={cn(
                "size-2 shrink-0 rounded-full",
                STATUS_DOT_CLASSES[row.status] ?? "bg-muted-foreground",
              )}
              role="status"
            />
          </TooltipWrapper>
        ) : null}
      </span>
    </AgentTreeIndent>
  );
}

function ArtifactSubpageRows(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const [userExpandedIds, setUserExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [userCollapsedIds, setUserCollapsedIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const openerRows = useOpenerRows();
  const search = useCommandState((state) => state.search);
  const searching = openerFilterQuery(openerRows) !== null || search.length > 0;
  const selectedValue = useCommandState((state) => state.value);
  const ownerMarkerRef = useRef<HTMLSpanElement>(null);
  const isExpanded = (row: NonNullable<CommandItemShape["artifactTreeRow"]>) =>
    !userCollapsedIds.has(row.nodeId) &&
    (row.depth === 0 || userExpandedIds.has(row.nodeId));
  const setRowExpanded = (
    row: NonNullable<CommandItemShape["artifactTreeRow"]>,
    expanded: boolean,
  ) => {
    setUserExpandedIds((ids) => {
      const next = new Set(ids);
      if (expanded) next.add(row.nodeId);
      else next.delete(row.nodeId);
      return next;
    });
    setUserCollapsedIds((ids) => {
      const next = new Set(ids);
      if (expanded) next.delete(row.nodeId);
      else next.add(row.nodeId);
      return next;
    });
  };
  const rowByNodeId = new Map(
    props.items.flatMap((item) =>
      item.artifactTreeRow === undefined
        ? []
        : [[item.artifactTreeRow.nodeId, item.artifactTreeRow] as const],
    ),
  );
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const ownerRoot = ownerMarkerRef.current?.closest("[cmdk-root]");
      if (
        !(event.target instanceof Element) ||
        ownerRoot === null ||
        ownerRoot === undefined ||
        event.target.closest("[cmdk-root]") !== ownerRoot
      ) {
        return;
      }
      const item = props.items.find(
        (candidate) => rowValue(openerRows, candidate) === selectedValue,
      );
      const row = item?.artifactTreeRow;
      if (row?.hasChildren !== true) return;
      const expanded = isExpanded(row);
      if (event.key === "ArrowRight" && !expanded) {
        event.preventDefault();
        event.stopPropagation();
        setRowExpanded(row, true);
      } else if (event.key === "ArrowLeft" && expanded) {
        event.preventDefault();
        event.stopPropagation();
        setRowExpanded(row, false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  });
  const descendantKeywords = treeDescendantKeywords(
    props.items,
    (item) => item.artifactTreeRow,
  );
  const visibleItems = searching
    ? props.items
    : props.items.filter(
        (item) =>
          item.artifactTreeRow === undefined ||
          item.artifactTreeRow.ancestorIds.every((id) => {
            const ancestor = rowByNodeId.get(id);
            return ancestor !== undefined && isExpanded(ancestor);
          }),
      );
  const rows = visibleItems.map((item) => {
    const row = item.artifactTreeRow;
    const expanded = row !== undefined && isExpanded(row);
    return (
      <PaletteItemRow
        key={item.id}
        value={rowValue(openerRows, item)}
        keywords={[
          ...item.keywords,
          ...(descendantKeywords.get(row?.nodeId ?? "") ?? []),
        ]}
        disabled={item.disabled === true}
        onSelect={() => props.onSelect(item)}
      >
        <ArtifactTreeItemLabel
          item={item}
          expanded={expanded}
          onToggle={
            row?.hasChildren === true
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setRowExpanded(row, !expanded);
                }
              : undefined
          }
        />
      </PaletteItemRow>
    );
  });
  return (
    <>
      <span ref={ownerMarkerRef} className="hidden" />
      {rows}
    </>
  );
}

function PathTreeItemLabel(props: {
  readonly item: CommandItemShape;
  readonly expanded: boolean;
  readonly onToggle: ((event: MouseEvent<HTMLSpanElement>) => void) | undefined;
}) {
  const row = props.item.pathTreeRow;
  if (row === undefined) return <SubpageItemLabel label={props.item.label} />;
  const FolderIcon = props.expanded ? FolderOpen : Folder;
  const gitStyle =
    row.gitStatus === undefined ? null : statusBadgeStyle(row.gitStatus);
  return (
    <AgentTreeIndent depth={row.depth}>
      <span className="flex min-w-0 items-center gap-2">
        {row.hasChildren ? (
          <TreeChevron expanded={props.expanded} onToggle={props.onToggle} />
        ) : (
          <TreeChevronSpacer />
        )}
        {row.kind === "directory" ? (
          <FolderIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        ) : (
          <MaterialFileIcon filename={row.path} className="size-4 shrink-0" />
        )}
        <SubpageItemLabel label={props.item.label} />
        {gitStyle === null ? null : (
          <GitStatusBadge
            letter={gitStyle.letter}
            tone={gitStyle.tone}
            label={gitStyle.label}
            withTooltip
            className={cn(
              "ml-auto h-4 min-w-4 px-0.5",
              gitStyle.tone === "muted" && "bg-foreground/8",
            )}
          />
        )}
      </span>
    </AgentTreeIndent>
  );
}

function PathSubpageRows(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const treeId =
    props.items.find((item) => item.pathTreeRow !== undefined)?.pathTreeRow
      ?.treeId ?? "";
  const expandedPaths = useOpenerFileTreeExpandedPaths(treeId);
  const togglePath = useOpenerFileTreeStore((state) => state.toggle);
  const openerRows = useOpenerRows();
  const search = useCommandState((state) => state.search);
  const searching = openerFilterQuery(openerRows) !== null || search.length > 0;
  const selectedValue = useCommandState((state) => state.value);
  const ownerMarkerRef = useRef<HTMLSpanElement>(null);
  const isExpanded = (row: NonNullable<CommandItemShape["pathTreeRow"]>) =>
    expandedPaths.includes(`${row.path}/`);
  const rowByNodeId = new Map(
    props.items.flatMap((item) =>
      item.pathTreeRow === undefined
        ? []
        : [[item.pathTreeRow.nodeId, item.pathTreeRow] as const],
    ),
  );
  const toggle = (row: NonNullable<CommandItemShape["pathTreeRow"]>) => {
    togglePath(row.treeId, `${row.path}/`);
  };
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const ownerRoot = ownerMarkerRef.current?.closest("[cmdk-root]");
      if (
        !(event.target instanceof Element) ||
        ownerRoot === null ||
        ownerRoot === undefined ||
        event.target.closest("[cmdk-root]") !== ownerRoot
      ) {
        return;
      }
      const item = props.items.find(
        (candidate) => rowValue(openerRows, candidate) === selectedValue,
      );
      const row = item?.pathTreeRow;
      if (row?.hasChildren !== true) return;
      const expanded = isExpanded(row);
      if (
        (event.key === "ArrowRight" && !expanded) ||
        (event.key === "ArrowLeft" && expanded)
      ) {
        event.preventDefault();
        event.stopPropagation();
        toggle(row);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  });
  const visibleItems = searching
    ? props.items
    : props.items.filter(
        (item) =>
          item.pathTreeRow === undefined ||
          item.pathTreeRow.ancestorIds.every((id) => {
            const ancestor = rowByNodeId.get(id);
            return ancestor !== undefined && isExpanded(ancestor);
          }),
      );
  const rows = visibleItems.map((item) => {
    const row = item.pathTreeRow;
    const expanded = row !== undefined && isExpanded(row);
    return (
      <PaletteItemRow
        key={item.id}
        value={rowValue(openerRows, item)}
        keywords={[...item.keywords]}
        disabled={item.disabled === true}
        onSelect={() => {
          if (row?.kind === "directory") toggle(row);
          else props.onSelect(item);
        }}
      >
        <PathTreeItemLabel
          item={item}
          expanded={expanded}
          onToggle={
            row?.hasChildren === true
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggle(row);
                }
              : undefined
          }
        />
      </PaletteItemRow>
    );
  });
  return (
    <>
      <span ref={ownerMarkerRef} className="hidden" />
      {rows}
    </>
  );
}

function RowStatusBadge({ children }: { readonly children: string }) {
  return (
    <Badge
      variant="muted"
      className="ml-auto shrink-0 border-border/70 bg-background/60"
    >
      {children}
    </Badge>
  );
}

/** Browser link destinations can wake a paid sandbox. Keep the terms visible at narrow widths. */
function BrowserHostDetails(props: {
  readonly item: CommandItemShape;
  readonly children: ReactNode;
}) {
  if (props.item.browserHostGestureKey === undefined) return props.children;
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      {props.children}
      {props.item.description !== null ? (
        <span className="wrap-anywhere text-ui-xs text-muted-foreground">
          {props.item.description}
        </span>
      ) : null}
      <span className="hidden text-ui-xs text-muted-foreground group-data-[selected=true]/command-item:block">
        Choose with ↑ or ↓, then press Enter.
      </span>
    </span>
  );
}

function FlatSubpageRows(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const openerRows = useOpenerRows();
  return props.items.map((item) => (
    <PaletteItemRow
      key={item.browserHostGestureKey ?? item.id}
      data-browser-host-choice={
        item.browserHostGestureKey === undefined ? undefined : "true"
      }
      value={rowValue(openerRows, item)}
      keywords={[...item.keywords]}
      disabled={item.disabled === true}
      onSelect={() => props.onSelect(item)}
    >
      <BrowserHostDetails item={item}>
        <SubpageItemLabel label={item.label} />
      </BrowserHostDetails>
      {item.hostBadge !== undefined ? (
        <RowStatusBadge>{item.hostBadge}</RowStatusBadge>
      ) : null}
      {item.statusBadge !== undefined ? (
        <RowStatusBadge>{item.statusBadge}</RowStatusBadge>
      ) : null}
    </PaletteItemRow>
  ));
}

/**
 * The Browser sub-page's action rows (vs. the open-tab inventory below them):
 * host pick, blank new tab, and the pasted-URL leaf the sub-page emits only
 * while the live query is an http(s) URL.
 */
const BROWSER_ACTION_IDS: ReadonlySet<string> = new Set([
  "open:browser:host",
  "open:browser:new",
  "open:browser:url",
]);

function BrowserSubpageView(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
  readonly emptySearchMessage: string | undefined;
}) {
  const openerRows = useOpenerRows();
  const query = openerFilterQuery(openerRows);
  const search = useCommandState((state) => state.search);
  const browserActions = rankForOpener(
    openerRows,
    props.items.filter((item) => BROWSER_ACTION_IDS.has(item.id)),
    itemHaystack,
  );
  const inventoryItems = rankForOpener(
    openerRows,
    props.items.filter((item) => !BROWSER_ACTION_IDS.has(item.id)),
    itemHaystack,
  );
  const hostLabel = props.items.find(
    (item) => item.id === "open:browser:host",
  )?.statusBadge;
  const bestScore = (list: ReadonlyArray<CommandItemShape>): number =>
    query === null || list.length === 0
      ? 0
      : rankScore(itemHaystack(list[0]), query);
  const groups = [
    query === null || browserActions.length > 0 ? (
      <CommandGroup key="browser" heading="Browser">
        <FlatSubpageRows items={browserActions} onSelect={props.onSelect} />
      </CommandGroup>
    ) : null,
    query === null || inventoryItems.length > 0 ? (
      <CommandGroup
        key="open-tabs"
        heading={
          hostLabel === undefined ? "Open tabs" : `Open tabs on ${hostLabel}`
        }
        className="mt-2"
      >
        <FlatSubpageRows items={inventoryItems} onSelect={props.onSelect} />
      </CommandGroup>
    ) : null,
  ];
  // While filtering, the group holding the best match leads, as cmdk orders
  // groups by their best score.
  if (bestScore(inventoryItems) > bestScore(browserActions)) groups.reverse();
  return (
    <>
      {props.emptySearchMessage !== undefined && search.trim().length > 0 ? (
        <CommandEmpty>{props.emptySearchMessage}</CommandEmpty>
      ) : null}
      {groups}
    </>
  );
}

interface SubpageViewProps {
  readonly subpage: CommandSubpage;
  readonly ctx: CommandContext;
  readonly onSelect: (item: CommandItemShape) => void;
  /**
   * Shown via `CommandEmpty` when a non-empty search matches zero rows.
   * Provided by the inline pane opener; omitted by the global command palette
   * so global sub-pages keep their existing empty-filter behavior.
   */
  readonly emptySearchMessage?: string;
}

export function SubpageView(props: SubpageViewProps) {
  const { subpage, ctx, onSelect, emptySearchMessage } = props;
  const items = subpage.useItems(ctx);
  const openerRows = useOpenerRows();
  const search =
    useCommandState((state): string | undefined => state.search) ?? "";
  if (subpage.id === "open:browser") {
    return (
      <BrowserSubpageView
        items={items}
        onSelect={onSelect}
        emptySearchMessage={emptySearchMessage}
      />
    );
  }
  if (subpage.id === "open:bots" || subpage.id === "open:threads") {
    return (
      <OpenerChatSubpageView
        heading={subpage.title}
        items={items}
        onSelect={onSelect}
        epicId={ctx.activeEpicId}
      />
    );
  }
  if (subpage.id === "open:agents") {
    return (
      <AgentSubpageView
        heading={subpage.title}
        items={items}
        onSelect={onSelect}
        epicId={ctx.activeEpicId}
      />
    );
  }
  let rows: ReactNode;
  let shown: ReadonlyArray<CommandItemShape>;
  if (subpage.id === "open:artifacts") {
    const descendantKeywords = treeDescendantKeywords(
      items,
      (item) => item.artifactTreeRow,
    );
    shown = rankForOpener(openerRows, items, (item) => ({
      value: buildCmdkValue(item),
      keywords: [
        ...item.keywords,
        ...(descendantKeywords.get(item.artifactTreeRow?.nodeId ?? "") ?? []),
      ],
      matchedFor: item.matchedFor ?? null,
    }));
    rows = <ArtifactSubpageRows items={shown} onSelect={onSelect} />;
  } else if (items.some((item) => item.pathTreeRow !== undefined)) {
    shown = rankForOpener(openerRows, items, itemHaystack);
    rows = <PathSubpageRows items={shown} onSelect={onSelect} />;
  } else {
    shown = rankForOpener(openerRows, items, itemHaystack);
    rows = <FlatSubpageRows items={shown} onSelect={onSelect} />;
  }
  let emptyMessage: string | null = null;
  if (items.length === 0) {
    emptyMessage = "Nothing available.";
  } else if (emptySearchMessage !== undefined && search.trim().length > 0) {
    emptyMessage = emptySearchMessage;
  }
  return (
    <>
      {emptyMessage === null ? null : (
        <CommandEmpty>{emptyMessage}</CommandEmpty>
      )}
      {shown.length > 0 || openerFilterQuery(openerRows) === null ? (
        <CommandGroup heading={subpage.title}>{rows}</CommandGroup>
      ) : null}
    </>
  );
}

interface OpenerRootViewProps {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}

/** The full "Bots → New bot" trail a deep row represents. */
function deepRowName(
  path: ReadonlyArray<string>,
  label: string,
  statusBadge: string | undefined,
): string {
  return statusBadge === undefined
    ? [...path, label].join(" → ")
    : [...path, label, statusBadge].join(" → ");
}

/**
 * Deep-row label: the sub-page path dimmed ("Bots → "), then the leaf label
 * through `SubpageItemLabel` so file-path labels keep their directory dimming.
 * The row carries an explicit `aria-label` (see `deepRowName`) because the
 * separators here are split across elements and styled with a flex `gap` - the
 * name computed from text content alone would run them together.
 */
function DeepPathLabel(props: {
  readonly path: ReadonlyArray<string>;
  readonly label: string;
}) {
  const { path, label } = props;
  return (
    <span className="flex min-w-0 items-baseline gap-1">
      <span className="truncate text-muted-foreground">
        {path.join(" → ")} →
      </span>
      <SubpageItemLabel label={label} />
    </span>
  );
}

/**
 * Depth bound for the deep view's recursion. The opener's own sub-pages bottom
 * out at level 3 (category → workspace → file); the cap only exists so a future
 * self-referential sub-page can't recurse the renderer to a hang.
 */
const OPENER_DEEP_MAX_DEPTH = 4;

/** A sub-page leaf found by a root query, any number of levels down. */
interface OpenerDeepRow {
  /** The sub-page and item ids: the row's key and cmdk value. */
  readonly key: string;
  /** Position in the category tree; equal scores keep this order. */
  readonly order: ReadonlyArray<number>;
  readonly item: CommandItemShape;
  readonly path: ReadonlyArray<string>;
  readonly haystack: RankHaystack;
}

function compareTreeOrder(
  left: ReadonlyArray<number>,
  right: ReadonlyArray<number>,
): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}

/**
 * Gathers the deep rows that nested sub-page components read through their own
 * `useItems` hooks, so the results list ranks them with the root destinations
 * in one place.
 */
interface OpenerDeepRowStore {
  readonly report: (
    source: string,
    rows: ReadonlyArray<OpenerDeepRow> | null,
  ) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => ReadonlyArray<OpenerDeepRow>;
}

function sameDeepRows(
  left: ReadonlyArray<OpenerDeepRow> | undefined,
  right: ReadonlyArray<OpenerDeepRow>,
): boolean {
  return (
    left !== undefined &&
    left.length === right.length &&
    left.every(
      (row, index) =>
        row.key === right[index].key &&
        row.item === right[index].item &&
        row.path.join("\u0000") === right[index].path.join("\u0000") &&
        compareTreeOrder(row.order, right[index].order) === 0,
    )
  );
}

function createOpenerDeepRowStore(): OpenerDeepRowStore {
  const rowsBySource = new Map<string, ReadonlyArray<OpenerDeepRow>>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlyArray<OpenerDeepRow> = [];
  return {
    report: (source, rows) => {
      if (rows === null) {
        if (!rowsBySource.delete(source)) return;
      } else {
        if (sameDeepRows(rowsBySource.get(source), rows)) return;
        rowsBySource.set(source, rows);
      }
      snapshot = [...rowsBySource.values()]
        .flat()
        .sort((left, right) => compareTreeOrder(left.order, right.order));
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
  };
}

interface OpenerDeepSourceProps {
  readonly subpage: CommandSubpage;
  readonly ctx: CommandContext;
  readonly path: ReadonlyArray<string>;
  readonly order: ReadonlyArray<number>;
  readonly store: OpenerDeepRowStore;
}

/**
 * Reports one sub-page's deep rows and mounts its nested sub-pages. Path
 * segments and legacy "agents"/"agent" aliases precede the item's title in the
 * matched text (and stay in its keywords for reverse-order queries) because
 * the fuzzy matcher is order-sensitive and would otherwise drop combined
 * queries like "agents maple" or "agent apricot".
 */
function OpenerDeepItemList(
  props: OpenerDeepSourceProps & {
    readonly items: ReadonlyArray<CommandItemShape>;
  },
) {
  const { subpage, items, ctx, path, order, store } = props;
  const source = order.join(".");
  const pathSegments = path.map((segment) => segment.toLowerCase());
  const legacyAliases = MOVED_CHAT_SUBPAGE_IDS.has(subpage.id)
    ? ["agents", "agent"]
    : [];
  const leaves = items.filter(
    (item) =>
      item.statusNotice === undefined && item.pathTreeRow?.kind !== "directory",
  );
  const rows = leaves.map((item, index): OpenerDeepRow => {
    const key = `${subpage.id}:${item.id}`;
    return {
      key,
      order: [...order, index],
      item,
      path,
      haystack: {
        value: [
          key,
          ...pathSegments,
          ...legacyAliases,
          buildCmdkValue(item),
        ].join(" "),
        keywords: [...item.keywords, ...pathSegments, ...legacyAliases],
        matchedFor: item.matchedFor ?? null,
      },
    };
  });
  useLayoutEffect(() => {
    store.report(source, rows);
  });
  useLayoutEffect(() => () => store.report(source, null), [store, source]);
  return leaves.map((item, index) =>
    item.subpage !== null && path.length < OPENER_DEEP_MAX_DEPTH ? (
      <OpenerDeepRows
        key={item.id}
        subpage={item.subpage}
        ctx={ctx}
        path={[...path, item.label]}
        order={[...order, index]}
        store={store}
      />
    ) : null,
  );
}

/**
 * One sub-page's deep rows, recursing into nested sub-pages. Recursion is
 * per-component (one `useItems` hook call each), so a dynamic number of nested
 * sub-pages stays rules-of-hooks safe.
 */
function OpenerDeepRows(props: OpenerDeepSourceProps) {
  const items = props.subpage.useItems(props.ctx);
  return <OpenerDeepItemList {...props} items={items} />;
}

function OpenerSharedChatDeepRows(
  props: OpenerDeepSourceProps & {
    readonly slice: OpenerChatSlice;
    /**
     * The host answers the task's title searches: the page's chats reach the
     * results through that search, and only its actions are matched here.
     */
    readonly served: boolean;
  },
) {
  const partition = useSharedOpenerChatPartition();
  const items = partition[props.slice];
  return (
    <OpenerDeepItemList
      {...props}
      items={
        props.served
          ? items.filter((item) => item.openerChatRow === undefined)
          : items
      }
    />
  );
}

/** A chat page among the opener root's categories. */
interface OpenerChatCategory {
  readonly slice: OpenerChatSlice;
  readonly subpageId: string;
  readonly label: string;
}

function openerChatCategories(
  items: ReadonlyArray<CommandItemShape>,
): ReadonlyArray<OpenerChatCategory> {
  return items.flatMap((item) => {
    const slice =
      item.subpage === null ? null : openerChatSliceOf(item.subpage);
    return slice === null || item.subpage === null
      ? []
      : [{ slice, subpageId: item.subpage.id, label: item.label }];
  });
}

/** Mounts every category's deep-row source while a root query is typed. */
function OpenerDeepSources(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly ctx: CommandContext;
  readonly store: OpenerDeepRowStore;
  readonly chatSearchServed: boolean;
}) {
  const { items, ctx, store } = props;
  const categories = items.filter(
    (item): item is CommandItemShape & { readonly subpage: CommandSubpage } =>
      item.subpage !== null,
  );
  const sources = categories.map((item, index) => {
    const sharedSlice = openerChatSliceOf(item.subpage);
    if (sharedSlice !== null) {
      return (
        <OpenerSharedChatDeepRows
          key={item.id}
          subpage={item.subpage}
          slice={sharedSlice}
          served={props.chatSearchServed}
          ctx={ctx}
          path={[item.label]}
          order={[index]}
          store={store}
        />
      );
    }
    return (
      <OpenerDeepRows
        key={item.id}
        subpage={item.subpage}
        ctx={ctx}
        path={[item.label]}
        order={[index]}
        store={store}
      />
    );
  });
  return <>{sources}</>;
}

function OpenerDeepRowContent(props: {
  readonly item: CommandItemShape;
  readonly path: ReadonlyArray<string>;
}) {
  const { item, path } = props;
  if (item.openerChatRow !== undefined) {
    return (
      <OpenerChatRowContent
        item={item}
        meta={item.openerChatRow}
        deepPath={path}
        showArchivedQualifier
      />
    );
  }
  if (item.id === "open:chats:new") {
    return <OpenerCreateBotRowContent label={item.label} deepPath={path} />;
  }
  return (
    <>
      <BrowserHostDetails item={item}>
        <DeepPathLabel
          path={path}
          label={item.pathTreeRow?.displayPath ?? item.label}
        />
      </BrowserHostDetails>
      {item.statusBadge !== undefined ? (
        <RowStatusBadge>{item.statusBadge}</RowStatusBadge>
      ) : null}
    </>
  );
}

function OpenerDeepResultRow(props: {
  readonly row: OpenerDeepRow;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { row, onSelect } = props;
  const { item, path } = row;
  const meta = item.openerChatRow;
  return (
    <PaletteItemRow
      key={item.browserHostGestureKey}
      data-browser-host-choice={
        item.browserHostGestureKey === undefined ? undefined : "true"
      }
      value={row.key}
      aria-label={
        meta !== undefined
          ? chatRowAccessibleName(item, meta, path, true)
          : deepRowName(path, item.label, item.statusBadge)
      }
      aria-description={
        item.browserHostGestureKey === undefined
          ? undefined
          : (item.description ?? undefined)
      }
      disabled={item.disabled === true}
      onSelect={() => onSelect(item)}
    >
      <OpenerDeepRowContent item={item} path={path} />
    </PaletteItemRow>
  );
}

function OpenerRootOption(props: {
  readonly item: CommandItemShape;
  readonly col: number | null;
  readonly gridCell: boolean;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { item, col, gridCell, onSelect } = props;
  const openerRows = useOpenerRows();
  const Icon = Object.hasOwn(OPENER_ROOT_ICONS, item.id)
    ? OPENER_ROOT_ICONS[item.id]
    : null;
  return (
    <PaletteItemRow
      value={rowValue(openerRows, item)}
      keywords={[...item.keywords]}
      disabled={item.disabled === true}
      data-opener-grid-cell={gridCell ? "true" : undefined}
      data-opener-col={col === null ? undefined : String(col)}
      onSelect={() => onSelect(item)}
    >
      {Icon !== null ? (
        <Icon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground group-data-[selected=true]/command-item:text-foreground"
        />
      ) : null}
      <span className={gridCell ? "min-w-0 wrap-anywhere" : "truncate"}>
        {item.label}
      </span>
      {item.subpage !== null ? (
        <ChevronRight
          aria-hidden
          data-opener-chevron=""
          className="ml-auto shrink-0 text-muted-foreground opacity-80 group-data-[selected=true]/command-item:text-foreground group-data-[selected=true]/command-item:opacity-100"
        />
      ) : null}
    </PaletteItemRow>
  );
}

/**
 * Opener root: categorized two-column destination grid (`Conversations`,
 * `Workspace`, `Tools`) when standard opener items are present, falling back
 * to a single group for synthetic items.
 */
export function OpenerRootView(props: OpenerRootViewProps) {
  const { items, onSelect } = props;
  if (items.length === 0) {
    return <CommandEmpty>Nothing to open.</CommandEmpty>;
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const placedIds = new Set<string>();
  const sections: {
    readonly id: string;
    readonly heading: string;
    readonly entries: ReadonlyArray<{
      readonly item: CommandItemShape;
      readonly col: number;
    }>;
  }[] = [];

  for (const group of OPENER_ROOT_GROUPS) {
    const entries: { readonly item: CommandItemShape; readonly col: number }[] =
      [];
    group.itemIds.forEach((id) => {
      const item = byId.get(id);
      if (item === undefined) return;
      placedIds.add(id);
      entries.push({ item, col: entries.length % 2 });
    });
    if (entries.length > 0) {
      sections.push({ id: group.id, heading: group.heading, entries });
    }
  }

  const ungrouped = items.filter((item) => !placedIds.has(item.id));
  if (sections.length === 0) {
    return (
      <CommandGroup heading="Open into pane">
        {ungrouped.map((item) => (
          <OpenerRootOption
            key={item.id}
            item={item}
            col={null}
            gridCell={false}
            onSelect={onSelect}
          />
        ))}
      </CommandGroup>
    );
  }

  return (
    <>
      {sections.map((section) => (
        <CommandGroup
          key={section.id}
          heading={section.heading}
          data-opener-grid-group="true"
        >
          {section.entries.map(({ item, col }) => (
            <OpenerRootOption
              key={item.id}
              item={item}
              col={col}
              gridCell
              onSelect={onSelect}
            />
          ))}
        </CommandGroup>
      ))}
      {ungrouped.length > 0 ? (
        <CommandGroup heading="More">
          {ungrouped.map((item) => (
            <OpenerRootOption
              key={item.id}
              item={item}
              col={null}
              gridCell={false}
              onSelect={onSelect}
            />
          ))}
        </CommandGroup>
      ) : null}
    </>
  );
}

interface OpenerRootSearchViewProps {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly ctx: CommandContext;
  readonly onSelect: (item: CommandItemShape) => void;
}

type OpenerSearchResult =
  | { readonly kind: "root"; readonly item: CommandItemShape }
  | { readonly kind: "deep"; readonly row: OpenerDeepRow };

function OpenerRootSearchResults(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly store: OpenerDeepRowStore;
  readonly ctx: CommandContext;
  readonly chatCategories: ReadonlyArray<OpenerChatCategory>;
  readonly chatSearchServed: boolean;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { items, store, ctx, chatCategories, onSelect } = props;
  const deepRows = useSyncExternalStore(store.subscribe, store.snapshot);
  const query = openerFilterQuery(useOpenerRows()) ?? "";
  const ranked = rankRows<OpenerSearchResult>(
    [
      ...items.map((item) => ({ kind: "root" as const, item })),
      ...deepRows.map((row) => ({ kind: "deep" as const, row })),
    ],
    query,
    (result) =>
      result.kind === "root" ? itemHaystack(result.item) : result.row.haystack,
  );
  return props.chatSearchServed && chatCategories.length > 0 ? (
    <OpenerRootChatResults
      ranked={ranked}
      ctx={ctx}
      query={query}
      chatCategories={chatCategories}
      onSelect={onSelect}
    />
  ) : (
    <OpenerRootResultList
      ranked={ranked}
      hits={[]}
      continuation={null}
      settled
      onSelect={onSelect}
    />
  );
}

/**
 * The ranked rows, then the chats a host that answers title searches matches,
 * each under its category, in the host's order.
 */
function OpenerRootChatResults(props: {
  readonly ranked: ReadonlyArray<OpenerSearchResult>;
  readonly ctx: CommandContext;
  readonly query: string;
  readonly chatCategories: ReadonlyArray<OpenerChatCategory>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { chatCategories } = props;
  const slices = useMemo(
    () => chatCategories.map((category) => category.slice),
    [chatCategories],
  );
  const chatHits = useOpenerRootChatHits(props.ctx, props.query, slices);
  const hits = (chatHits?.hits ?? []).flatMap((hit): OpenerDeepRow[] => {
    const category = chatCategories.find((entry) => entry.slice === hit.slice);
    return category === undefined
      ? []
      : [
          {
            key: `${category.subpageId}:${hit.item.id}`,
            order: [],
            item: hit.item,
            path: [category.label],
            haystack: { value: "", keywords: [], matchedFor: null },
          },
        ];
  });
  const continuation = chatHits?.continuation ?? null;
  const failure = chatHits?.failure ?? null;
  return (
    <>
      <OpenerRootResultList
        ranked={props.ranked}
        hits={hits}
        continuation={continuation}
        settled={chatHits === null || (!chatHits.undecided && failure === null)}
        onSelect={props.onSelect}
      />
      {failure === null ? null : (
        <>
          <OpenerEmptyStatusMessage label={failure.notice} />
          <SearchRetryGroup items={[failure.retry]} onSelect={props.onSelect} />
        </>
      )}
      {chatHits?.loading === true && continuation === null ? (
        <div
          className="flex px-2 py-1.5"
          data-testid="opener-chat-search-loading"
        >
          <AgentSpinningDots
            className={undefined}
            tone="muted"
            testId={undefined}
            variant={undefined}
          />
        </div>
      ) : null}
    </>
  );
}

/**
 * The opener root's results list. "No matches" waits for `settled`: every
 * source of rows has answered whole.
 */
function OpenerRootResultList(props: {
  readonly ranked: ReadonlyArray<OpenerSearchResult>;
  readonly hits: ReadonlyArray<OpenerDeepRow>;
  readonly continuation: CommandItemShape | null;
  readonly settled: boolean;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { ranked, hits, continuation, onSelect } = props;
  return (
    <>
      {props.settled ? <CommandEmpty>No matches</CommandEmpty> : null}
      {ranked.length + hits.length > 0 || continuation !== null ? (
        <CommandGroup data-opener-results-group="true">
          {ranked.map((result) =>
            result.kind === "root" ? (
              <OpenerRootOption
                key={result.item.id}
                item={result.item}
                col={null}
                gridCell={false}
                onSelect={onSelect}
              />
            ) : (
              <OpenerDeepResultRow
                key={result.row.key}
                row={result.row}
                onSelect={onSelect}
              />
            ),
          )}
          {hits.map((row) => (
            <OpenerDeepResultRow key={row.key} row={row} onSelect={onSelect} />
          ))}
          {continuation === null ? null : (
            <SearchContinuationRow item={continuation} onSelect={onSelect} />
          )}
        </CommandGroup>
      ) : null}
    </>
  );
}

/**
 * Single ranked flat list rendered while typing at the opener root: matching
 * root destinations and every sub-page leaf, any number of levels down, with
 * its full category path, so a root query like "create" surfaces
 * "Bots → New bot" without drilling in. On a host that answers the task's
 * title searches, the chats it matches follow those, in the host's order.
 */
export function OpenerRootSearchView(props: OpenerRootSearchViewProps) {
  const { items, ctx, onSelect } = props;
  const [store] = useState(createOpenerDeepRowStore);
  const chatSearchServed = useOpenerChatSearchServed(ctx.activeEpicId);
  const chatCategories = useMemo(() => openerChatCategories(items), [items]);
  const body = (
    <>
      <OpenerDeepSources
        items={items}
        ctx={ctx}
        store={store}
        chatSearchServed={chatSearchServed}
      />
      <OpenerRootSearchResults
        items={items}
        store={store}
        ctx={ctx}
        chatCategories={chatCategories}
        chatSearchServed={chatSearchServed}
        onSelect={onSelect}
      />
    </>
  );
  // One read of the task's chats for every chat category and the search.
  return chatCategories.length > 0 ? (
    <OpenerChatPartitionProvider ctx={ctx}>{body}</OpenerChatPartitionProvider>
  ) : (
    body
  );
}
