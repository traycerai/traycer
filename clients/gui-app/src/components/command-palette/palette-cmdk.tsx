/**
 * Shared cmdk list views used by BOTH the modal command palette
 * (`command-palette-shell.tsx`) and the inline in-pane opener
 * (`components/epic-canvas/canvas/pane-opener.tsx`): the sub-page view and the
 * opener root/search views. Non-component helpers (filter, row value,
 * controller hook) live in `palette-cmdk-controller.ts`.
 */
import {
  Fragment,
  useEffect,
  useRef,
  useState,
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
  MessagesSquare,
  Plus,
  Search,
  Smartphone,
  Terminal,
  Trash2,
  type LucideIcon,
} from "lucide-react";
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
import { buildCmdkValue } from "@/components/command-palette/palette-cmdk-controller";
import { usePaletteLiveQuery } from "@/lib/commands/palette-query-context";
import { OPENER_ROOT_GROUPS } from "@/lib/commands/sources/open.source";
import {
  useAgentsOpenerItems,
  useBotsOpenerItems,
  useThreadsOpenerItems,
} from "@/lib/commands/sources/open/agents-subpage";
import {
  OpenerChatPartitionProvider,
  useSharedOpenerChatPartition,
  type OpenerChatPartition,
} from "@/lib/commands/sources/open/chats-subpage";
import type {
  CommandContext,
  CommandItem as CommandItemShape,
  CommandSubpage,
  OpenerChatRowMeta,
} from "@/lib/commands/types";

const OPENER_ROOT_ICONS: Readonly<Record<string, LucideIcon>> = {
  "open:category:bots": Bot,
  "open:category:threads": MessagesSquare,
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
      <BotMascot chatId={meta.chatId} appearance={meta.appearance} size="xs" />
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
            <span className="shrink-0 text-muted-foreground">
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
 * React key that remounts a cmdk item whenever its searchable keywords change
 * for the same `value` (for example, a thread whose parent bot resolves late
 * after a publication redirect). cmdk 1.1.1 ignores `keywords` changes when
 * `value` is unchanged and skips `filterItems` on value updates, so remounting
 * forces a fresh registration and live `filtered.count`/`groups` recomputation.
 */
function cmdkKeywordsKey(
  baseKey: string,
  keywords: ReadonlyArray<string>,
): string {
  return keywords.length === 0 ? baseKey : JSON.stringify([baseKey, keywords]);
}

function OpenerChatSubpageView(props: {
  readonly heading: string;
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  // Switch into the flat filtered group on the React query render BEFORE
  // CommandInput's passive effect updates cmdk's internal search state, so
  // cmdk scores, sorts, and selects against mounted DOM items on the first
  // filter rather than against newly mounted null placeholders.
  const liveQuery = usePaletteLiveQuery();
  const cmdkSearch = useCommandState((state) => state.search);
  const filtering = liveQuery.trim().length > 0 || cmdkSearch.trim().length > 0;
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
          key={cmdkKeywordsKey(item.id, item.keywords)}
          value={buildCmdkValue(item)}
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
        key={cmdkKeywordsKey(item.id, item.keywords)}
        value={buildCmdkValue(item)}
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

  if (filtering) {
    return (
      <>
        <CommandEmpty>No matches</CommandEmpty>
        <CommandGroup>
          {[...activeItems, ...archivedItems].map((item) =>
            renderRow(item, true),
          )}
        </CommandGroup>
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
  const liveQuery = usePaletteLiveQuery();
  const cmdkSearch = useCommandState((state) => state.search);
  const selectedValue = useCommandState((state) => state.value);
  const ownerMarkerRef = useRef<HTMLSpanElement>(null);
  const filtering = liveQuery.trim().length > 0 || cmdkSearch.trim().length > 0;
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
      const item = selectable.find(
        (candidate) => buildCmdkValue(candidate) === selectedValue,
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
      const rowKeywords = [
        ...item.keywords,
        ...(descendantKeywords.get(row?.nodeId ?? "") ?? []),
      ];
      return (
        <PaletteItemRow
          key={cmdkKeywordsKey(item.id, rowKeywords)}
          value={buildCmdkValue(item)}
          keywords={rowKeywords}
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

  if (filtering) {
    return (
      <>
        <span ref={ownerMarkerRef} className="hidden" />
        <CommandEmpty>No matches</CommandEmpty>
        <CommandGroup>
          {renderRows([...activeItems, ...archivedItems], true)}
        </CommandGroup>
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
  const search = useCommandState((state) => state.search);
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
        (candidate) => buildCmdkValue(candidate) === selectedValue,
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
  const visibleItems =
    search.length > 0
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
        value={buildCmdkValue(item)}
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
  const search = useCommandState((state) => state.search);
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
        (candidate) => buildCmdkValue(candidate) === selectedValue,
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
  const visibleItems =
    search.length > 0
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
        value={buildCmdkValue(item)}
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

function FlatSubpageRows(props: {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  return props.items.map((item) => (
    <PaletteItemRow
      key={item.id}
      value={buildCmdkValue(item)}
      keywords={[...item.keywords]}
      disabled={item.disabled === true}
      onSelect={() => props.onSelect(item)}
    >
      <SubpageItemLabel label={item.label} />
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
  const search = useCommandState((state) => state.search);
  const browserActions = props.items.filter((item) =>
    BROWSER_ACTION_IDS.has(item.id),
  );
  const inventoryItems = props.items.filter(
    (item) => !BROWSER_ACTION_IDS.has(item.id),
  );
  const hostLabel = browserActions.find(
    (item) => item.id === "open:browser:host",
  )?.statusBadge;
  return (
    <>
      {props.emptySearchMessage !== undefined && search.trim().length > 0 ? (
        <CommandEmpty>{props.emptySearchMessage}</CommandEmpty>
      ) : null}
      <CommandGroup heading="Browser">
        <FlatSubpageRows items={browserActions} onSelect={props.onSelect} />
      </CommandGroup>
      <CommandGroup
        heading={
          hostLabel === undefined ? "Open tabs" : `Open tabs on ${hostLabel}`
        }
        className="mt-2"
      >
        <FlatSubpageRows items={inventoryItems} onSelect={props.onSelect} />
      </CommandGroup>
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
      />
    );
  }
  if (subpage.id === "open:agents") {
    return (
      <AgentSubpageView
        heading={subpage.title}
        items={items}
        onSelect={onSelect}
      />
    );
  }
  let rows: ReactNode;
  if (subpage.id === "open:artifacts") {
    rows = <ArtifactSubpageRows items={items} onSelect={onSelect} />;
  } else if (items.some((item) => item.pathTreeRow !== undefined)) {
    rows = <PathSubpageRows items={items} onSelect={onSelect} />;
  } else {
    rows = <FlatSubpageRows items={items} onSelect={onSelect} />;
  }
  return (
    <>
      {items.length === 0 ? (
        <CommandEmpty>Nothing available.</CommandEmpty>
      ) : emptySearchMessage !== undefined && search.trim().length > 0 ? (
        <CommandEmpty>{emptySearchMessage}</CommandEmpty>
      ) : null}
      <CommandGroup heading={subpage.title}>{rows}</CommandGroup>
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

interface OpenerDeepRowsProps {
  readonly subpage: CommandSubpage;
  readonly ctx: CommandContext;
  readonly path: ReadonlyArray<string>;
  readonly onSelect: (item: CommandItemShape) => void;
}

type SharedChatSlice = keyof OpenerChatPartition;

function sharedChatSliceForSubpage(
  subpage: CommandSubpage,
): SharedChatSlice | null {
  if (subpage.useItems === useBotsOpenerItems) return "bots";
  if (subpage.useItems === useThreadsOpenerItems) return "threads";
  if (subpage.useItems === useAgentsOpenerItems) return "workers";
  return null;
}

interface OpenerDeepItemListProps {
  readonly subpage: CommandSubpage;
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly ctx: CommandContext;
  readonly path: ReadonlyArray<string>;
  readonly onSelect: (item: CommandItemShape) => void;
}

/**
 * Renders one sub-page's deep-search rows and recurses into nested sub-pages.
 * Path segments and legacy "agents"/"agent" aliases precede the item's title
 * in cmdk's searchable value (and stay in `keywords` for reverse-order
 * queries) because cmdk's fuzzy matcher is order-sensitive and would otherwise
 * drop combined queries like "agents maple" or "agent apricot".
 */
function OpenerDeepItemList(props: OpenerDeepItemListProps) {
  const { subpage, items, ctx, path, onSelect } = props;
  const pathSegments = path.map((segment) => segment.toLowerCase());
  const legacyAliases = MOVED_CHAT_SUBPAGE_IDS.has(subpage.id)
    ? ["agents", "agent"]
    : [];
  return (
    <>
      {items
        .filter(
          (item) =>
            item.statusNotice === undefined &&
            item.pathTreeRow?.kind !== "directory",
        )
        .map((item) => {
          const rowIdentity = `${subpage.id}:${item.id}`;
          const meta = item.openerChatRow;
          const rowKeywords = [
            ...item.keywords,
            ...pathSegments,
            ...legacyAliases,
          ];
          return (
            <Fragment key={rowIdentity}>
              <PaletteItemRow
                key={cmdkKeywordsKey(rowIdentity, rowKeywords)}
                value={[
                  rowIdentity,
                  ...pathSegments,
                  ...legacyAliases,
                  buildCmdkValue(item),
                ].join(" ")}
                keywords={rowKeywords}
                aria-label={
                  meta !== undefined
                    ? chatRowAccessibleName(item, meta, path, true)
                    : deepRowName(path, item.label, item.statusBadge)
                }
                disabled={item.disabled === true}
                onSelect={() => onSelect(item)}
              >
                {meta !== undefined ? (
                  <OpenerChatRowContent
                    item={item}
                    meta={meta}
                    deepPath={path}
                    showArchivedQualifier
                  />
                ) : item.id === "open:chats:new" ? (
                  <OpenerCreateBotRowContent
                    label={item.label}
                    deepPath={path}
                  />
                ) : (
                  <>
                    <DeepPathLabel
                      path={path}
                      label={item.pathTreeRow?.displayPath ?? item.label}
                    />
                    {item.statusBadge !== undefined ? (
                      <RowStatusBadge>{item.statusBadge}</RowStatusBadge>
                    ) : null}
                  </>
                )}
              </PaletteItemRow>
              {item.subpage !== null && path.length < OPENER_DEEP_MAX_DEPTH ? (
                <OpenerDeepRows
                  subpage={item.subpage}
                  ctx={ctx}
                  path={[...path, item.label]}
                  onSelect={onSelect}
                />
              ) : null}
            </Fragment>
          );
        })}
    </>
  );
}

/**
 * One sub-page's rows for the deep view, recursing into nested sub-pages.
 * Recursion is per-component (one `useItems` hook call each), so a dynamic
 * number of nested sub-pages stays rules-of-hooks safe.
 */
function OpenerDeepRows(props: OpenerDeepRowsProps) {
  const { subpage, ctx, path, onSelect } = props;
  const items = subpage.useItems(ctx);
  return (
    <OpenerDeepItemList
      subpage={subpage}
      items={items}
      ctx={ctx}
      path={path}
      onSelect={onSelect}
    />
  );
}

function OpenerSharedChatDeepRows(props: {
  readonly subpage: CommandSubpage;
  readonly slice: SharedChatSlice;
  readonly ctx: CommandContext;
  readonly path: ReadonlyArray<string>;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { subpage, slice, ctx, path, onSelect } = props;
  const partition = useSharedOpenerChatPartition();
  return (
    <OpenerDeepItemList
      subpage={subpage}
      items={partition[slice]}
      ctx={ctx}
      path={path}
      onSelect={onSelect}
    />
  );
}

interface OpenerDeepViewProps {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly ctx: CommandContext;
  readonly onSelect: (item: CommandItemShape) => void;
}

/**
 * Flattened deep matches for the opener root: every sub-page leaf, any number
 * of levels down, rendered with its full category path so a root query like
 * "create" surfaces "Bots → New bot" without drilling in. Mounted only while a
 * query is typed; cmdk's filter owns ranking inside the caller's flat results
 * group. Shares one `OpenerChatPartitionProvider` pass across the real Bots,
 * Threads, and Workers pickers.
 */
function OpenerDeepView(props: OpenerDeepViewProps) {
  const { items, ctx, onSelect } = props;
  const categories = items.filter(
    (item): item is CommandItemShape & { readonly subpage: CommandSubpage } =>
      item.subpage !== null,
  );
  const hasSharedChatCategory = categories.some(
    (item) => sharedChatSliceForSubpage(item.subpage) !== null,
  );
  const rows = categories.map((item) => {
    const sharedSlice = sharedChatSliceForSubpage(item.subpage);
    if (sharedSlice !== null) {
      return (
        <OpenerSharedChatDeepRows
          key={item.id}
          subpage={item.subpage}
          slice={sharedSlice}
          ctx={ctx}
          path={[item.label]}
          onSelect={onSelect}
        />
      );
    }
    return (
      <OpenerDeepRows
        key={item.id}
        subpage={item.subpage}
        ctx={ctx}
        path={[item.label]}
        onSelect={onSelect}
      />
    );
  });
  if (hasSharedChatCategory) {
    return (
      <OpenerChatPartitionProvider ctx={ctx}>
        {rows}
      </OpenerChatPartitionProvider>
    );
  }
  return <>{rows}</>;
}

function OpenerRootOption(props: {
  readonly item: CommandItemShape;
  readonly col: number | null;
  readonly gridCell: boolean;
  readonly onSelect: (item: CommandItemShape) => void;
}) {
  const { item, col, gridCell, onSelect } = props;
  const Icon = Object.hasOwn(OPENER_ROOT_ICONS, item.id)
    ? OPENER_ROOT_ICONS[item.id]
    : null;
  return (
    <PaletteItemRow
      value={buildCmdkValue(item)}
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

/**
 * Single ranked flat list rendered while typing at the opener root: combines
 * matching root destinations and deep sub-page results in one group so cmdk
 * ranks them together.
 */
export function OpenerRootSearchView(props: OpenerRootSearchViewProps) {
  const { items, ctx, onSelect } = props;
  return (
    <>
      <CommandEmpty>No matches</CommandEmpty>
      <CommandGroup data-opener-results-group="true">
        {items.map((item) => (
          <OpenerRootOption
            key={item.id}
            item={item}
            col={null}
            gridCell={false}
            onSelect={onSelect}
          />
        ))}
        <OpenerDeepView items={items} ctx={ctx} onSelect={onSelect} />
      </CommandGroup>
    </>
  );
}
