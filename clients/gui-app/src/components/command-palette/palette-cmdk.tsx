/**
 * Shared cmdk list views used by BOTH the modal command palette
 * (`command-palette-shell.tsx`) and the inline in-pane opener
 * (`components/epic-canvas/canvas/pane-opener.tsx`): the sub-page view and the
 * opener root view. Non-component helpers (filter, row value, controller hook)
 * live in `palette-cmdk-controller.ts`.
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
import { OPENER_ROOT_GROUPS } from "@/lib/commands/sources/open.source";
import type {
  CommandContext,
  CommandItem as CommandItemShape,
  CommandSubpage,
} from "@/lib/commands/types";

const OPENER_ROOT_ICONS: Readonly<Record<string, LucideIcon>> = {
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
    <span className="flex min-w-0 border-l border-border/60 pl-3">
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

function AgentTreeItemLabel(props: {
  readonly item: CommandItemShape;
  readonly expanded: boolean;
  readonly onToggle: ((event: MouseEvent<HTMLSpanElement>) => void) | undefined;
}) {
  const row = props.item.agentTreeRow;
  if (row === undefined) return <SubpageItemLabel label={props.item.label} />;
  let statusLabel = "Worker idle";
  let icon = (
    <MessageSquare aria-hidden className="size-3.5 text-muted-foreground" />
  );
  if (row.activity === "turn") {
    statusLabel = "Worker in progress";
    icon = (
      <span className="inline-flex text-primary">
        <AgentSpinningDots
          className="size-3.5"
          testId={`agent-opener-running-${props.item.id}`}
          variant="dots2"
        />
      </span>
    );
  } else if (row.activity === "background") {
    statusLabel = "Worker working in background";
    icon = (
      <StatusGlyph
        status="background"
        className="size-3.5"
        testId={`agent-opener-background-${props.item.id}`}
        label={null}
      />
    );
  }
  return (
    <AgentTreeIndent depth={row.depth}>
      <span className="flex min-w-0 items-center gap-2">
        {row.hasChildren ? (
          <TreeChevron expanded={props.expanded} onToggle={props.onToggle} />
        ) : (
          <TreeChevronSpacer />
        )}
        <TooltipWrapper
          label={statusLabel}
          side="right"
          sideOffset={undefined}
          align={undefined}
        >
          <span
            className="flex size-4 shrink-0 items-center justify-center"
            role="status"
            aria-label={statusLabel}
          >
            {icon}
          </span>
        </TooltipWrapper>
        <SubpageItemLabel label={props.item.label} />
      </span>
    </AgentTreeIndent>
  );
}

function AgentSubpageRows(props: {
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
  const search = useCommandState((state) => state.search);
  const selectedValue = useCommandState((state) => state.value);
  const ownerMarkerRef = useRef<HTMLSpanElement>(null);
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
    props.items.flatMap((item) =>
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
      const item = props.items.find(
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
    props.items,
    (item) => item.agentTreeRow,
  );
  const visibleItems =
    search.length > 0
      ? props.items
      : props.items.filter(
          (item) =>
            item.agentTreeRow === undefined ||
            item.agentTreeRow.ancestorIds.every((id) => {
              const ancestor = rowByNodeId.get(id);
              return ancestor !== undefined && isExpanded(ancestor);
            }),
        );
  const rows = visibleItems.map((item) => {
    const row = item.agentTreeRow;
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
        <AgentTreeItemLabel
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
        {item.hostBadge !== undefined ? (
          <RowStatusBadge>{item.hostBadge}</RowStatusBadge>
        ) : null}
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
}) {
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
  const search =
    useCommandState((state): string | undefined => state.search) ?? "";
  const items = subpage.useItems(ctx);
  if (subpage.id === "open:browser") {
    return <BrowserSubpageView items={items} onSelect={onSelect} />;
  }
  let rows: ReactNode;
  if (subpage.id === "open:agents") {
    rows = <AgentSubpageRows items={items} onSelect={onSelect} />;
  } else if (subpage.id === "open:artifacts") {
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

/** The full "Workers → New agent (messages)" trail a deep row represents. */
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
 * Deep-row label: the sub-page path dimmed ("Workers → "), then the leaf label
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

/**
 * One sub-page's rows for the deep view, recursing into nested sub-pages.
 * Recursion is per-component (one `useItems` hook call each), so a dynamic
 * number of nested sub-pages stays rules-of-hooks safe. The path segments are
 * appended to the row's keywords so combined queries like "workers new" match.
 */
function OpenerDeepRows(props: OpenerDeepRowsProps) {
  const { subpage, ctx, path, onSelect } = props;
  const items = subpage.useItems(ctx);
  return (
    <>
      {items
        .filter((item) => item.pathTreeRow?.kind !== "directory")
        .map((item) => {
          const rowIdentity = `${subpage.id}:${item.id}`;
          return (
            <Fragment key={rowIdentity}>
              <PaletteItemRow
                value={`${rowIdentity} ${buildCmdkValue(item)}`}
                keywords={[
                  ...item.keywords,
                  ...path.map((segment) => segment.toLowerCase()),
                ]}
                aria-label={deepRowName(path, item.label, item.statusBadge)}
                disabled={item.disabled === true}
                onSelect={() => onSelect(item)}
              >
                <DeepPathLabel
                  path={path}
                  label={item.pathTreeRow?.displayPath ?? item.label}
                />
                {item.statusBadge !== undefined ? (
                  <RowStatusBadge>{item.statusBadge}</RowStatusBadge>
                ) : null}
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

interface OpenerDeepViewProps {
  readonly items: ReadonlyArray<CommandItemShape>;
  readonly ctx: CommandContext;
  readonly onSelect: (item: CommandItemShape) => void;
}

/**
 * Flattened deep matches for the opener root: every sub-page leaf, any number
 * of levels down, rendered with its full category path so a root query like
 * "create" surfaces "Workers → New agent (messages)" without drilling in. Mounted
 * only while a query is typed (the empty-query root shows categories alone);
 * cmdk's filter owns which rows actually show.
 */
function OpenerDeepView(props: OpenerDeepViewProps) {
  const { items, ctx, onSelect } = props;
  const categories = items.filter(
    (item): item is CommandItemShape & { readonly subpage: CommandSubpage } =>
      item.subpage !== null,
  );
  return (
    <>
      {categories.map((item) => (
        <OpenerDeepRows
          key={item.id}
          subpage={item.subpage}
          ctx={ctx}
          path={[item.label]}
          onSelect={onSelect}
        />
      ))}
    </>
  );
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
      <CommandGroup>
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
