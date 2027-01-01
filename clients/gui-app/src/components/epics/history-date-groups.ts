import { createLocalDateFormatter } from "@/lib/local-date-formatter";
import {
  historyRowTimeMs,
  type HistoryItem,
  type HistorySortOption,
} from "@/components/home/data/home-page.data";

export interface HistoryRowGroup {
  /** Stable while pages load and days pass: "pinned", "today", "2026-11". */
  readonly key: string;
  readonly label: string;
  readonly items: ReadonlyArray<HistoryItem>;
}

interface HistoryDateGroup {
  readonly key: string;
  readonly label: string;
  /** The earliest instant the group holds, which orders the groups. */
  readonly startMs: number;
}

/**
 * The sorts whose order is a time the row itself carries. "Last viewed" is
 * not one: the server orders by it and never sends the time.
 */
const DATED_SORTS: ReadonlySet<HistorySortOption> = new Set([
  "recent",
  "created-desc",
  "oldest",
]);

/** Local midnight, `daysAgo` calendar days before the day of `ms`. */
function startOfDayMs(ms: number, daysAgo: number): number {
  const date = new Date(ms);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - daysAgo,
  ).getTime();
}

const month = createLocalDateFormatter({ month: "long" });
const monthAndYear = createLocalDateFormatter({
  month: "long",
  year: "numeric",
});

function historyDateGroup(timeMs: number, nowMs: number): HistoryDateGroup {
  const today = startOfDayMs(nowMs, 0);
  if (timeMs >= today) {
    return { key: "today", label: "Today", startMs: today };
  }
  const yesterday = startOfDayMs(nowMs, 1);
  if (timeMs >= yesterday) {
    return { key: "yesterday", label: "Yesterday", startMs: yesterday };
  }
  const weekAgo = startOfDayMs(nowMs, 7);
  if (timeMs >= weekAgo) {
    return { key: "week", label: "Previous 7 days", startMs: weekAgo };
  }
  const time = new Date(timeMs);
  const now = new Date(nowMs);
  const startMs = new Date(time.getFullYear(), time.getMonth(), 1).getTime();
  const sameYear = time.getFullYear() === now.getFullYear();
  if (sameYear && time.getMonth() === now.getMonth()) {
    return {
      key: "month",
      label: `Earlier in ${month(time)}`,
      startMs,
    };
  }
  return {
    key: `${time.getFullYear()}-${time.getMonth() + 1}`,
    label: sameYear ? month(time) : monthAndYear(time),
    startMs,
  };
}

/**
 * History's rows under the headings they are listed by: pinned tasks first,
 * then dates for a time sort, or one "Tasks" group for the others. Rows keep
 * their order within a group, so a later page adds to the groups it belongs to.
 */
export function groupHistoryRows(
  items: ReadonlyArray<HistoryItem>,
  sort: HistorySortOption,
  nowMs: number,
): ReadonlyArray<HistoryRowGroup> {
  const pinned = items.filter((item) => item.isPinned);
  const rest = items.filter((item) => !item.isPinned);
  const groups: HistoryRowGroup[] =
    pinned.length === 0
      ? []
      : [{ key: "pinned", label: "Pinned", items: pinned }];
  if (!DATED_SORTS.has(sort)) {
    if (rest.length > 0) {
      groups.push({ key: "tasks", label: "Tasks", items: rest });
    }
    return groups;
  }
  const dated = new Map<string, HistoryDateGroup & { items: HistoryItem[] }>();
  for (const item of rest) {
    const group = historyDateGroup(historyRowTimeMs(item, sort), nowMs);
    const existing = dated.get(group.key);
    if (existing === undefined)
      dated.set(group.key, { ...group, items: [item] });
    else existing.items.push(item);
  }
  const direction = sort === "oldest" ? 1 : -1;
  return groups.concat(
    [...dated.values()].sort((a, b) => (a.startMs - b.startMs) * direction),
  );
}
