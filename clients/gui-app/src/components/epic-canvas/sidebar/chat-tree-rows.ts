import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { EpicTreeIndex } from "@/lib/epic-selectors";
import {
  sortNodeIdsWithClock,
  type NodeComparator,
  type NodeSortClock,
  type SortableNode,
} from "@/lib/epic-sort";
import {
  localChatRowKey,
  type UnifiedChatEntry,
  type UnifiedCloudChatEntry,
} from "@/lib/chats/unified-chat-list";
import { filterPanelChildIds } from "@/components/epic-canvas/sidebar/epic-sidebar-filter";
import type { SidebarTreeFilterFn } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";

/**
 * The chat tree as the flat list of rows it draws, in the order it draws them.
 *
 * The virtual list renders a window of this list, so the list says everything
 * a nested tree would: which rows are drawn (a collapsed branch draws none of
 * its descendants), in which order, how deep, and where each row sits in the
 * group of its parent's children - see {@link flattenChatTreeRows}.
 */
interface ChatTreeRowBase {
  /**
   * The row's identity: React key, the virtualizer's item key, and the pin
   * key. A child's key is its parent's key, `/`, then its own, so a row that
   * moves to another parent is a different row - it leaves one place and
   * appears in the other, exactly as an element moving between two `<ul>`s
   * did - while a row that keeps its parent keeps its key when siblings
   * reorder around it.
   */
  readonly key: string;
  readonly parentKey: string | null;
  /** 0 for a root row. */
  readonly depth: number;
  /** 1-based position among the rows of the group it is drawn in. */
  readonly posInSet: number;
  readonly setSize: number;
  /** Whether the row has children that would be drawn when it is expanded. */
  readonly hasChildren: boolean;
  /**
   * The row's expansion as its component reads it. A local row reports its
   * own membership in the expanded set whether or not it has children (the
   * chevron and the archive affordance read it that way); a cloud row reports
   * an open branch only when it has one.
   */
  readonly expanded: boolean;
}

export interface ChatTreeLocalRow extends ChatTreeRowBase {
  readonly kind: "local";
  readonly nodeId: string;
}

export interface ChatTreeCloudRow extends ChatTreeRowBase {
  readonly kind: "cloud";
  /** `chat.identity.chatId`: what the row publishes as `data-sidebar-node-id`. */
  readonly nodeId: string;
  readonly chat: CloudChatSummary;
  /** The id the panel's expansion store keys this branch by. */
  readonly expansionId: string;
}

interface ChatTreePendingRow extends ChatTreeRowBase {
  readonly kind: "pending";
  readonly nodeId: null;
  readonly name: string;
}

/**
 * A bot in the Bots panel's layout of the tree: the panel draws the bot's
 * own block, and its workers follow it as the tree's rows.
 */
export interface ChatTreeBotRow extends ChatTreeRowBase {
  readonly kind: "bot";
  /** The bot's chat id: what its block publishes as `data-sidebar-node-id`. */
  readonly nodeId: string;
  readonly bot: ChatTreeBotRef;
}

/**
 * A bot as the panel knows it: its own or an archived one by chat id, a
 * teammate's by its cloud row key.
 */
export interface ChatTreeBotRef {
  readonly kind: "own" | "archived" | "teammate";
  readonly key: string;
}

/** A group's heading in the Bots panel's layout of the tree. */
export interface ChatTreeHeadingRow extends ChatTreeRowBase {
  readonly kind: "heading";
  readonly nodeId: null;
  readonly heading: ChatTreeHeading;
  /** How many rows the group lists at its top level. */
  readonly count: number;
}

/** The workers under no listed bot, and the archived bots. */
export type ChatTreeHeading = "without-bot" | "archived";

export type ChatTreeRow =
  | ChatTreeLocalRow
  | ChatTreeCloudRow
  | ChatTreePendingRow
  | ChatTreeBotRow
  | ChatTreeHeadingRow;

export interface ChatTreeRowModel {
  readonly rows: readonly ChatTreeRow[];
  /**
   * Moves exactly when the sequence of row keys changes: a row added,
   * removed, reordered, or shown or hidden by a branch toggling. A row whose
   * own facts change without moving leaves it alone.
   */
  readonly revision: number;
  readonly indexByKey: ReadonlyMap<string, number>;
}

/** A root "being created" row, in the order the panel lists them. */
export interface ChatTreePendingRootInput {
  readonly key: string;
  readonly name: string;
}

export const PENDING_LOCAL_ROOT_KEY = "pending:local-root";
export const PENDING_ACKNOWLEDGED_ROOT_KEY = "pending:ack-root";

export function pendingPreAckRowKey(tempId: string): string {
  return `pending:pre-ack:${tempId}`;
}

export function pendingCreateRowKey(id: string): string {
  return `pending:create:${id}`;
}

function childRowKey(parentKey: string, ownKey: string): string {
  return `${parentKey}/${ownKey}`;
}

/** The local-child key segment, the same form a local root key takes. */
function localChildSegment(nodeId: string): string {
  return `local:${nodeId}`;
}

export interface FlattenChatTreeRowsInput {
  /**
   * The interleaved root list (`mergeChatListEntries`): local roots and cloud
   * rows, cloud rows already nested under their orchestrators.
   */
  readonly listEntries: readonly UnifiedChatEntry[];
  readonly pendingRoots: readonly ChatTreePendingRootInput[];
  readonly tree: EpicTreeIndex;
  readonly expandedIds: ReadonlySet<string>;
  /**
   * The panel's combined visibility (filter, search, reveal and archive
   * hiding); `null` when nothing narrows the tree.
   */
  readonly visibleIds: ReadonlySet<string> | null;
  readonly treeFilter: SidebarTreeFilterFn;
  readonly comparator: NodeComparator | null;
  readonly clock: NodeSortClock | null;
}

/** A row before its group is complete: it learns its place once its siblings are known. */
interface PlannedRow {
  readonly build: (posInSet: number, setSize: number) => ChatTreeRow;
  readonly children: readonly PlannedRow[];
}

/** A bot's planned block, with how many rows it holds folded or not. */
interface PlannedBot extends PlannedRow {
  readonly childCount: number;
}

/** Where a row sits in the tree. */
interface RowPlacement {
  readonly key: string;
  readonly parentKey: string | null;
  readonly depth: number;
}

/**
 * How a local child is drawn under its parent: as a row of its own, `lift`ed
 * (it draws no row and its children take its place, sorted in with its
 * siblings), or `skip`ped with everything under it.
 */
export type ChatTreeChildPlacement = "row" | "lift" | "skip";

/** What placing a local row's children reads. */
interface RowPlannerInput {
  readonly tree: EpicTreeIndex;
  readonly expandedIds: ReadonlySet<string>;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly treeFilter: SidebarTreeFilterFn;
  readonly comparator: NodeComparator | null;
  readonly clock: NodeSortClock | null;
  /** `null` draws every child as its own row. */
  readonly childPlacement: ((nodeId: string) => ChatTreeChildPlacement) | null;
}

interface RowPlanner {
  /** A local node's children as drawn: kind, visibility, placement, order. */
  readonly childIdsOf: (nodeId: string) => readonly string[];
  readonly planLocal: (
    nodeId: string,
    at: RowPlacement,
    ancestors: ReadonlySet<string>,
  ) => PlannedRow | null;
  readonly planCloud: (
    entry: UnifiedCloudChatEntry,
    key: string,
    parentKey: string | null,
    depth: number,
  ) => PlannedRow;
}

function rowPlanner(input: RowPlannerInput): RowPlanner {
  const { tree } = input;

  const filteredChildIds = (nodeId: string): readonly string[] => {
    if (!Object.hasOwn(tree.childrenByParent, nodeId)) return [];
    return filterPanelChildIds(
      tree.childrenByParent[nodeId],
      tree.nodeById,
      input,
    );
  };

  // `lifting` guards a malformed parent cycle through lifted nodes.
  const placedChildIds = (
    nodeId: string,
    placement: (nodeId: string) => ChatTreeChildPlacement,
    lifting: ReadonlySet<string>,
  ): readonly string[] => {
    const placed: string[] = [];
    let lifted = false;
    for (const childId of filteredChildIds(nodeId)) {
      const how = placement(childId);
      if (how === "row") placed.push(childId);
      else if (how === "lift" && !lifting.has(childId)) {
        lifted = true;
        placed.push(
          ...placedChildIds(childId, placement, new Set(lifting).add(childId)),
        );
      }
    }
    return lifted
      ? sortNodeIdsWithClock(
          placed,
          tree.nodeById,
          input.comparator,
          input.clock,
        )
      : placed;
  };

  const childIdsOf = (nodeId: string): readonly string[] => {
    const placement = input.childPlacement;
    if (placement === null) return filteredChildIds(nodeId);
    return placedChildIds(nodeId, placement, new Set([nodeId]));
  };

  // `ancestors` guards a malformed parent cycle, which would never finish.
  const planLocal = (
    nodeId: string,
    at: RowPlacement,
    ancestors: ReadonlySet<string>,
  ): PlannedRow | null => {
    const { key, parentKey, depth } = at;
    if (!Object.hasOwn(tree.nodeById, nodeId)) return null;
    if (!input.treeFilter(tree.nodeById[nodeId].type)) return null;
    const childIds = childIdsOf(nodeId);
    const expanded = input.expandedIds.has(nodeId);
    const hasChildren = childIds.length > 0;
    const children: PlannedRow[] = [];
    if (hasChildren && expanded && !ancestors.has(nodeId)) {
      const nextAncestors = new Set(ancestors).add(nodeId);
      for (const childId of childIds) {
        const child = planLocal(
          childId,
          {
            key: childRowKey(key, localChildSegment(childId)),
            parentKey: key,
            depth: depth + 1,
          },
          nextAncestors,
        );
        if (child !== null) children.push(child);
      }
    }
    return {
      build: (posInSet, setSize) => ({
        kind: "local",
        key,
        parentKey,
        depth,
        posInSet,
        setSize,
        nodeId,
        hasChildren,
        expanded,
      }),
      children,
    };
  };

  const planCloud = (
    entry: UnifiedCloudChatEntry,
    key: string,
    parentKey: string | null,
    depth: number,
  ): PlannedRow => {
    const hasChildren = entry.children.length > 0;
    const expanded = hasChildren && input.expandedIds.has(entry.key);
    return {
      build: (posInSet, setSize) => ({
        kind: "cloud",
        key,
        parentKey,
        depth,
        posInSet,
        setSize,
        nodeId: entry.chat.identity.chatId,
        chat: entry.chat,
        expansionId: entry.key,
        hasChildren,
        expanded,
      }),
      children: expanded
        ? entry.children.map((child) =>
            planCloud(child, childRowKey(key, child.key), key, depth + 1),
          )
        : [],
    };
  };

  return { childIdsOf, planLocal, planCloud };
}

/** A root entry, local or cloud, as its planned row. */
function planRootEntry(
  planner: RowPlanner,
  entry: UnifiedChatEntry,
): PlannedRow | null {
  if (entry.kind === "local") {
    return planner.planLocal(
      entry.nodeId,
      { key: entry.key, parentKey: null, depth: 0 },
      new Set(),
    );
  }
  return planner.planCloud(entry, entry.key, null, 0);
}

/** The planned rows, in preorder, each with its place in its group. */
function emitPlannedRows(roots: readonly PlannedRow[]): readonly ChatTreeRow[] {
  const rows: ChatTreeRow[] = [];
  const emit = (group: readonly PlannedRow[]): void => {
    group.forEach((planned, index) => {
      rows.push(planned.build(index + 1, group.length));
      emit(planned.children);
    });
  };
  emit(roots);
  return rows;
}

/**
 * The rows the chat tree draws, in preorder. Each group:
 *
 * - The root group is `listEntries` - local roots and cloud rows in their one
 *   interleaved order - followed by the pending-create rows.
 * - A local row's children are its children in the tree that pass the panel's
 *   node-kind filter and visibility, sorted by the panel's comparator and
 *   clock (`filterPanelChildIds`).
 * - A cloud row's children are its `children` entries.
 *
 * A branch's children are listed only while it is expanded. A local root the
 * tree no longer holds, or whose kind the panel does not draw, draws no row.
 */
export function flattenChatTreeRows(
  input: FlattenChatTreeRowsInput,
): readonly ChatTreeRow[] {
  const planner = rowPlanner({ ...input, childPlacement: null });
  const roots: PlannedRow[] = [];
  for (const entry of input.listEntries) {
    const planned = planRootEntry(planner, entry);
    if (planned !== null) roots.push(planned);
  }
  for (const pending of input.pendingRoots) {
    roots.push({
      build: (posInSet, setSize) => ({
        kind: "pending",
        key: pending.key,
        parentKey: null,
        depth: 0,
        posInSet,
        setSize,
        nodeId: null,
        name: pending.name,
        hasChildren: false,
        expanded: false,
      }),
      children: [],
    });
  }
  return emitPlannedRows(roots);
}

/** One of the Bots panel's bots, in the order the panel lists them. */
export interface ChatTreeBotEntry {
  readonly ref: ChatTreeBotRef;
  /** The bot's chat id. */
  readonly nodeId: string;
}

export interface FlattenBotsTreeRowsInput extends Omit<
  RowPlannerInput,
  "childPlacement"
> {
  /** How a chat under a bot is drawn: a bot the panel lists is skipped. */
  readonly childPlacement: (nodeId: string) => ChatTreeChildPlacement;
  /** The person's own bots, then teammates', in the panel's order. */
  readonly bots: readonly ChatTreeBotEntry[];
  /** A teammate's bot's cloud rows, by its key, threads already lifted. */
  readonly cloudChildrenOf: (
    botKey: string,
  ) => readonly UnifiedCloudChatEntry[];
  /** The local roots under no listed bot, as `childPlacement` places them. */
  readonly withoutBotRootIds: readonly string[];
  /** The cloud rows under no listed bot. */
  readonly withoutBotCloud: readonly UnifiedCloudChatEntry[];
  /** The roots being created, drawn last under no bot. */
  readonly pendingRoots: readonly ChatTreePendingRootInput[];
  /** A cloud row as the comparator reads it, its activity clock applied. */
  readonly cloudSortable: (entry: UnifiedCloudChatEntry) => SortableNode;
  /** The archived bots, newest first. */
  readonly archivedBots: readonly string[];
  /**
   * Whether the archived bots are listed. While they are not, one is listed
   * only for a chat under it that the tree still shows (an archived worker
   * asking for attention, as a failed one does), for a reveal, or while the
   * tree's archive view keeps the bot itself (open in a tile, working or
   * unread).
   */
  readonly showArchivedBots: boolean;
  /** The bots a reveal lands on or under, listed whatever the archive view. */
  readonly revealBotIds: ReadonlySet<string>;
  /**
   * The panel searches: only the bots that hold a match are listed, each
   * open, and a group's heading only over the rows it holds.
   */
  readonly searching: boolean;
}

/** The id a bot's fold is kept by: its chat id, or a teammate's row key. */
export function chatTreeBotFoldId(entry: ChatTreeBotEntry): string {
  return entry.ref.kind === "teammate" ? entry.ref.key : entry.nodeId;
}

const BOT_ROW_KEY_PREFIX = "bot:";
const HEADING_ROW_KEY_PREFIX = "heading:";

/**
 * The rows the Bots panel draws: each bot, then its threads and workers as
 * the tree's rows one level in, then the chats under no listed bot under
 * their heading, then the archived bots under theirs, each with its chats.
 * While archived bots are hidden, one still shows for a chat under it that
 * the tree shows, or for a reveal.
 *
 * A bot folds like any row (`chatTreeBotFoldId`). A bot the panel lists is
 * drawn as its own block, never as a row under another chat.
 */
export function flattenBotsTreeRows(
  input: FlattenBotsTreeRowsInput,
): readonly ChatTreeRow[] {
  const planner = rowPlanner(input);
  const planBot = (entry: ChatTreeBotEntry): PlannedBot => {
    const key = `${BOT_ROW_KEY_PREFIX}${entry.ref.key}`;
    const expanded =
      input.searching || input.expandedIds.has(chatTreeBotFoldId(entry));
    const children: PlannedRow[] = [];
    let childCount = 0;
    if (entry.ref.kind === "teammate") {
      const cloudChildren = input.cloudChildrenOf(entry.ref.key);
      childCount = cloudChildren.length;
      for (const child of expanded ? cloudChildren : []) {
        children.push(
          planner.planCloud(child, childRowKey(key, child.key), key, 1),
        );
      }
    } else if (Object.hasOwn(input.tree.nodeById, entry.nodeId)) {
      const ancestors = new Set([entry.nodeId]);
      const childIds = planner.childIdsOf(entry.nodeId);
      childCount = childIds.length;
      for (const childId of expanded ? childIds : []) {
        const child = planner.planLocal(
          childId,
          {
            key: childRowKey(key, localChildSegment(childId)),
            parentKey: key,
            depth: 1,
          },
          ancestors,
        );
        if (child !== null) children.push(child);
      }
    }
    return {
      build: (posInSet, setSize) => ({
        kind: "bot",
        key,
        parentKey: null,
        depth: 0,
        posInSet,
        setSize,
        nodeId: entry.nodeId,
        bot: entry.ref,
        hasChildren: childCount > 0,
        expanded: childCount > 0 && expanded,
      }),
      children,
      childCount,
    };
  };
  const planHeading = (
    heading: ChatTreeHeading,
    count: number,
  ): PlannedRow => ({
    build: (posInSet, setSize) => ({
      kind: "heading",
      key: `${HEADING_ROW_KEY_PREFIX}${heading}`,
      parentKey: null,
      depth: 0,
      posInSet,
      setSize,
      nodeId: null,
      heading,
      count,
      hasChildren: false,
      expanded: false,
    }),
    children: [],
  });

  const roots: PlannedRow[] = input.bots
    .map(planBot)
    .filter((planned) => !input.searching || planned.childCount > 0);
  // Local and cloud rows in one order, by the same clock.
  const withoutBotSorted: { planned: PlannedRow; sortable: SortableNode }[] =
    [];
  const placedRootIds: string[] = [];
  for (const id of input.withoutBotRootIds) {
    const how = input.childPlacement(id);
    if (how === "row") placedRootIds.push(id);
    else if (how === "lift") placedRootIds.push(...planner.childIdsOf(id));
  }
  for (const id of placedRootIds) {
    const planned = planner.planLocal(
      id,
      { key: localChatRowKey(id), parentKey: null, depth: 0 },
      new Set(),
    );
    if (planned === null) continue;
    const node = input.tree.nodeById[id];
    const at = input.clock?.get(id);
    withoutBotSorted.push({
      planned,
      sortable: at === undefined ? node : { ...node, updatedAt: at },
    });
  }
  for (const entry of input.withoutBotCloud) {
    withoutBotSorted.push({
      planned: planner.planCloud(entry, entry.key, null, 0),
      sortable: input.cloudSortable(entry),
    });
  }
  const compare = input.comparator;
  if (compare !== null) {
    withoutBotSorted.sort((a, b) => compare(a.sortable, b.sortable));
  }
  const withoutBot = withoutBotSorted.map((item) => item.planned);
  for (const pending of input.pendingRoots) {
    withoutBot.push({
      build: (posInSet, setSize) => ({
        kind: "pending",
        key: pending.key,
        parentKey: null,
        depth: 0,
        posInSet,
        setSize,
        nodeId: null,
        name: pending.name,
        hasChildren: false,
        expanded: false,
      }),
      children: [],
    });
  }
  if (withoutBot.length > 0) {
    roots.push(planHeading("without-bot", withoutBot.length), ...withoutBot);
  }
  const archived = input.archivedBots
    .map((id) => planBot({ ref: { kind: "archived", key: id }, nodeId: id }))
    .filter(
      (planned, index) =>
        (input.showArchivedBots && !input.searching) ||
        planned.childCount > 0 ||
        input.revealBotIds.has(input.archivedBots[index]) ||
        input.visibleIds?.has(input.archivedBots[index]) === true,
    );
  if ((input.showArchivedBots && !input.searching) || archived.length > 0) {
    roots.push(planHeading("archived", archived.length), ...archived);
  }
  return emitPlannedRows(roots);
}

/**
 * Cloud rows as `placementOf` places them, at every level: a `lift`ed row is
 * replaced by its rows, sorted in with their new siblings by `compare`, and a
 * `skip`ped one is left out with its rows.
 */
export function placeCloudEntries(
  entries: readonly UnifiedCloudChatEntry[],
  placementOf: (entry: UnifiedCloudChatEntry) => ChatTreeChildPlacement,
  compare: (a: UnifiedCloudChatEntry, b: UnifiedCloudChatEntry) => number,
): readonly UnifiedCloudChatEntry[] {
  const placed: UnifiedCloudChatEntry[] = [];
  let lifted = false;
  for (const entry of entries) {
    const how = placementOf(entry);
    if (how === "lift") {
      lifted = true;
      placed.push(...placeCloudEntries(entry.children, placementOf, compare));
    } else if (how === "row") {
      placed.push({
        ...entry,
        children: placeCloudEntries(entry.children, placementOf, compare),
      });
    }
  }
  return lifted ? placed.sort(compare) : placed;
}

/**
 * Whether two summaries of the same chat say the same thing. A list rebuilt
 * with equal content must leave its rows as they were: the row model keeps
 * the previous rows only when nothing they draw changed, and re-renders until
 * it does. `identity` is not compared because the row key already carries it.
 */
function sameCloudChat(a: CloudChatSummary, b: CloudChatSummary): boolean {
  if (a === b) return true;
  const bEntries = Object.entries(b);
  const bValues = new Map(bEntries);
  const aEntries = Object.entries(a);
  return (
    aEntries.length === bEntries.length &&
    aEntries.every(
      ([field, value]) =>
        field === "identity" ||
        (bValues.has(field) && Object.is(value, bValues.get(field))),
    )
  );
}

function sameRow(a: ChatTreeRow, b: ChatTreeRow): boolean {
  if (
    a.kind !== b.kind ||
    a.key !== b.key ||
    a.parentKey !== b.parentKey ||
    a.depth !== b.depth ||
    a.posInSet !== b.posInSet ||
    a.setSize !== b.setSize ||
    a.hasChildren !== b.hasChildren ||
    a.expanded !== b.expanded ||
    a.nodeId !== b.nodeId
  ) {
    return false;
  }
  return sameKindFacts(a, b);
}

/** Whether two rows of one kind and place say the same of their own kind. */
function sameKindFacts(a: ChatTreeRow, b: ChatTreeRow): boolean {
  if (a.kind === "cloud" && b.kind === "cloud") {
    return a.expansionId === b.expansionId && sameCloudChat(a.chat, b.chat);
  }
  if (a.kind === "pending" && b.kind === "pending") return a.name === b.name;
  if (a.kind === "bot" && b.kind === "bot") {
    return a.bot.kind === b.bot.kind && a.bot.key === b.bot.key;
  }
  if (a.kind === "heading" && b.kind === "heading") {
    return a.heading === b.heading && a.count === b.count;
  }
  return true;
}

/**
 * `next`, with every row that equals its predecessor of the same key replaced
 * by that predecessor, so a row whose facts did not change is the same object
 * and a memoised consumer of it does not re-render.
 */
export function stabilizeChatTreeRows(
  previous: readonly ChatTreeRow[],
  next: readonly ChatTreeRow[],
): readonly ChatTreeRow[] {
  if (previous.length === 0) return next.length === 0 ? previous : next;
  const previousByKey = new Map<string, ChatTreeRow>();
  for (const row of previous) previousByKey.set(row.key, row);
  let changed = previous.length !== next.length;
  const stable = next.map((row, index) => {
    const before = previousByKey.get(row.key);
    const kept = before !== undefined && sameRow(before, row) ? before : row;
    if (kept !== previous[index]) changed = true;
    return kept;
  });
  return changed ? stable : previous;
}

/** Whether two row lists draw the same keys in the same order. */
export function sameRowKeySequence(
  a: readonly ChatTreeRow[],
  b: readonly ChatTreeRow[],
): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index].key !== b[index].key) return false;
  }
  return true;
}

/** The inclusive end of each row's subtree in a preorder list. */
export function subtreeEnds(rows: readonly ChatTreeRow[]): readonly number[] {
  const ends: number[] = [];
  const open: number[] = [];
  for (const [index, row] of rows.entries()) {
    let ancestor = open.at(-1);
    while (ancestor !== undefined && rows[ancestor].depth >= row.depth) {
      ends[ancestor] = index - 1;
      open.pop();
      ancestor = open.at(-1);
    }
    open.push(index);
  }
  for (const ancestor of open) ends[ancestor] = rows.length - 1;
  return ends;
}

export function indexRowsByKey(
  rows: readonly ChatTreeRow[],
): ReadonlyMap<string, number> {
  const indexByKey = new Map<string, number>();
  rows.forEach((row, index) => indexByKey.set(row.key, index));
  return indexByKey;
}
