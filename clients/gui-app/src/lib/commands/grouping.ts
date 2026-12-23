/**
 * Pure helpers for organizing palette items into the groups the
 * renderer draws. No React; unit-testable in isolation.
 */
import type {
  CommandGroupId,
  CommandItem,
  CommandScope,
} from "@/lib/commands/types";

export interface CommandGroupBucket {
  readonly id: CommandGroupId;
  readonly label: string;
  readonly items: ReadonlyArray<CommandItem>;
}

const GROUP_LABELS: Readonly<Record<CommandGroupId, string>> = {
  pinned: "Pinned",
  missingPins: "Pinned, not available here",
  recents: "Recent",
  suggested: "Suggested",
  actions: "Actions",
  navigation: "Navigation",
  epics: "Tasks",
  mainBots: "Main bots",
  bots: "Bots",
  theme: "Theme",
  help: "Help",
  open: "Open into pane",
};

const DEFAULT_GROUP_ORDER: ReadonlyArray<CommandGroupId> = [
  "mainBots",
  "suggested",
  "epics",
  "bots",
  "actions",
  "navigation",
  "theme",
  "help",
];

/**
 * Partition items into their declared groups, drop empty groups,
 * and sort each group's items alphabetically by label. Returns the
 * groups in `DEFAULT_GROUP_ORDER`; the pin groups and `recents` are
 * composed separately by the renderer, on top of everything but the
 * main bots.
 */
export function bucketItems(
  items: ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandGroupBucket> {
  const byGroup = new Map<CommandGroupId, Array<CommandItem>>();
  for (const item of items) {
    const list = byGroup.get(item.group);
    if (list === undefined) {
      byGroup.set(item.group, [item]);
    } else {
      list.push(item);
    }
  }

  const buckets: Array<CommandGroupBucket> = [];
  for (const id of DEFAULT_GROUP_ORDER) {
    const list = byGroup.get(id);
    if (list === undefined || list.length === 0) continue;
    const sorted = list.toSorted((a, b) => a.label.localeCompare(b.label));
    buckets.push({ id, label: GROUP_LABELS[id], items: sorted });
  }
  return buckets;
}

/**
 * Build the recents group from a list of item ids + the current
 * item pool. Unknown ids (e.g. a source that no longer emits the
 * item) are silently pruned so stale ids never surface an empty
 * row.
 */
export function buildRecentsBucket(
  recentIds: ReadonlyArray<string>,
  pool: ReadonlyArray<CommandItem>,
): CommandGroupBucket | null {
  if (recentIds.length === 0) return null;
  const byId = new Map(pool.map((item) => [item.id, item]));
  const resolved: Array<CommandItem> = [];
  for (const id of recentIds) {
    const item = byId.get(id);
    if (item !== undefined) resolved.push(item);
  }
  if (resolved.length === 0) return null;
  return { id: "recents", label: GROUP_LABELS.recents, items: resolved };
}

/**
 * Rows that were merged into another, by the id a saved pin may still hold.
 * Such a pin shows and runs the row that took over. A row still listed under
 * its old id (the model list, where the composer has no picker) keeps its pin.
 */
const MERGED_ROW_IDS: ReadonlyMap<string, string> = new Map([
  ["nav:epics", "action:app.history.open"],
  ["action:app.settings.open", "nav:settings"],
  ["history:back", "action:nav.back"],
  ["history:forward", "action:nav.forward"],
  ["composer:switch-model", "composer:open-model-picker"],
]);

export interface ResolvedPins {
  /** Each pinned row's id, in pin order, to every saved id that shows as it. */
  readonly savedIdsByRowId: ReadonlyMap<string, ReadonlyArray<string>>;
  /** Saved ids that show as no row in the pool. */
  readonly missingIds: ReadonlyArray<string>;
}

/** Match saved pins to the rows they show as. */
export function resolvePins(
  pinnedIds: ReadonlyArray<string>,
  pool: ReadonlyArray<CommandItem>,
): ResolvedPins {
  const rowIds = new Set(pool.map((item) => item.id));
  const savedIdsByRowId = new Map<string, ReadonlyArray<string>>();
  const missingIds: Array<string> = [];
  for (const savedId of pinnedIds) {
    const rowId = rowIds.has(savedId) ? savedId : MERGED_ROW_IDS.get(savedId);
    if (rowId === undefined || !rowIds.has(rowId)) {
      missingIds.push(savedId);
      continue;
    }
    savedIdsByRowId.set(rowId, [
      ...(savedIdsByRowId.get(rowId) ?? []),
      savedId,
    ]);
  }
  return { savedIdsByRowId, missingIds };
}

/** One row per saved pin that has none of its own, so it can be unpinned. */
export function buildMissingPinsBucket(
  missingIds: ReadonlyArray<string>,
): CommandGroupBucket | null {
  if (missingIds.length === 0) return null;
  return {
    id: "missingPins",
    label: GROUP_LABELS.missingPins,
    items: missingIds.map((id) => ({
      id,
      label: "Unpin command",
      description: null,
      keywords: [],
      group: "missingPins",
      scope: "actions",
      shortcut: null,
      actionId: null,
      run: () => undefined,
      subpage: null,
    })),
  };
}

/**
 * Build the pinned group. Pinned ids preserve user-defined order
 * rather than re-sorting alphabetically.
 */
export function buildPinnedBucket(
  pinnedIds: ReadonlyArray<string>,
  pool: ReadonlyArray<CommandItem>,
): CommandGroupBucket | null {
  if (pinnedIds.length === 0) return null;
  const byId = new Map(pool.map((item) => [item.id, item]));
  const resolved: Array<CommandItem> = [];
  for (const id of pinnedIds) {
    const item = byId.get(id);
    if (item !== undefined) resolved.push(item);
  }
  if (resolved.length === 0) return null;
  return { id: "pinned", label: GROUP_LABELS.pinned, items: resolved };
}

/**
 * Filter a pool down to items whose scope matches `activeScope`.
 * `null` scope means "everything" and is the normal default.
 */
export function filterByScope(
  items: ReadonlyArray<CommandItem>,
  activeScope: CommandScope | null,
): ReadonlyArray<CommandItem> {
  if (activeScope === null) return items;
  return items.filter((item) => item.scope === activeScope);
}
