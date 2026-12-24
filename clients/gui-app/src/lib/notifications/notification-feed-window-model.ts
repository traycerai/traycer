import {
  createTemporalGroupClassifier,
  type NotificationTemporalGroup,
} from "@/lib/notifications/notification-temporal-group";

/** Estimated height of one notification row, used until the row is measured. */
export const NOTIFICATION_FEED_ROW_ESTIMATE_PX = 76;

/** Estimated height of a Today / Yesterday / Earlier separator. */
export const NOTIFICATION_FEED_SEPARATOR_ESTIMATE_PX = 28;

/**
 * Rows mounted on each side of the viewport. Fixed so a long history cannot
 * grow the window.
 */
export const NOTIFICATION_FEED_ROW_OVERSCAN = 6;

/**
 * Viewport used when the scrollport has not been measured yet (jsdom reports
 * 0). Tall enough that the small feeds the existing tests render are mounted
 * in full, and short of mounting a 1,500-row history.
 */
export const NOTIFICATION_FEED_UNMEASURED_VIEWPORT_PX = 2400;

/** Matches the separator's `top-5` (1.25rem at a 16px root). */
export const NOTIFICATION_FEED_SEPARATOR_STICKY_PX = 20;

export const NOTIFICATION_FEED_UNMEASURED_WIDTH_PX = 320;

/** Prompt count above which the inbox drawer windows its `Needs you` list. */
export const NEEDS_YOU_WINDOW_THRESHOLD = 32;

/** Estimated height of one `Needs you` prompt button until measured. */
export const NEEDS_YOU_ROW_ESTIMATE_PX = 56;

export const TEMPORAL_GROUP_LABEL: Readonly<
  Record<NotificationTemporalGroup, string>
> = {
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

export interface NotificationFeedRowItem {
  readonly kind: "row";
  readonly key: string;
  readonly feedId: string;
  readonly departing: boolean;
  readonly highlightRelocation: boolean;
}

interface NotificationFeedSeparatorItem {
  readonly kind: "separator";
  readonly key: string;
  readonly group: NotificationTemporalGroup;
}

/**
 * A row that is not a notification, such as a skill change waiting for the
 * person's decision or skills that changed without approval: the section that
 * placed it draws it by its `feedId`.
 */
interface NotificationFeedOtherItem {
  readonly kind: "other";
  readonly key: string;
  readonly feedId: string;
}

export type NotificationFeedItem =
  | NotificationFeedRowItem
  | NotificationFeedSeparatorItem
  | NotificationFeedOtherItem;

/** A row that is not a notification, with the time it sorts by. */
export interface TimedFeedRow {
  readonly feedId: string;
  readonly at: number;
}

export interface NotificationFeedSeparatorPlacement {
  readonly index: number;
  readonly item: NotificationFeedSeparatorItem;
}

interface NotificationFeedRowPlacement {
  readonly indexByFeedId: ReadonlyMap<string, number>;
  readonly positionByFeedId: ReadonlyMap<string, number>;
  readonly setSize: number;
  readonly separators: ReadonlyArray<NotificationFeedSeparatorPlacement>;
}

/** Where a notification sorts in Attention: its tier, then newest first. */
export interface AttentionPlace {
  readonly createdAt: number;
  readonly blocking: boolean;
}

/**
 * Attention's notification rows in the order given (blocking first, newest
 * first within a tier), with each of `others` sorted in as a blocking row of
 * its time: it waits on the person as a prompt does. So it comes after the
 * newer blocking rows and before the older ones and every failure. A
 * notification whose place is unknown places nothing.
 */
export function attentionFeedItems(
  ids: readonly string[],
  others: readonly TimedFeedRow[],
  placeByFeedId: ReadonlyMap<string, AttentionPlace>,
): readonly NotificationFeedItem[] {
  const waiting = others.toSorted((a, b) => b.at - a.at);
  const items: NotificationFeedItem[] = [];
  const placeBefore = (place: AttentionPlace): void => {
    while (
      waiting.length > 0 &&
      (!place.blocking || waiting[0].at > place.createdAt)
    ) {
      const other = waiting.shift();
      if (other !== undefined) items.push(otherItem(other.feedId));
    }
  };
  for (const feedId of ids) {
    const place = placeByFeedId.get(feedId);
    if (place !== undefined) placeBefore(place);
    items.push({
      kind: "row",
      key: feedId,
      feedId,
      departing: false,
      highlightRelocation: false,
    });
  }
  for (const other of waiting) items.push(otherItem(other.feedId));
  return items;
}

function otherItem(feedId: string): NotificationFeedOtherItem {
  return { kind: "other", key: feedId, feedId };
}

/** The feed ids `items` draws, in its order: every row, notification or not. */
export function feedItemIds(items: readonly NotificationFeedItem[]): string[] {
  return items.flatMap((item) =>
    item.kind === "separator" ? [] : [item.feedId],
  );
}

/**
 * Recent's notification rows in the order given (newest first), with each of
 * `others` sorted in by its time, and a separator wherever the calendar-day
 * group changes. A notification whose timestamp is missing is still emitted,
 * places nothing, and does not open or close a group.
 */
export function recentFeedItems(input: {
  readonly ids: readonly string[];
  readonly others: readonly TimedFeedRow[];
  readonly createdAtByFeedId: ReadonlyMap<string, number>;
  readonly now: number;
  readonly relocatedIds: ReadonlySet<string>;
  readonly suppressSoleEarlier: boolean;
}): readonly NotificationFeedItem[] {
  const { ids, createdAtByFeedId, now, relocatedIds } = input;
  const classifyGroup = createTemporalGroupClassifier(now);
  const waiting = input.others.toSorted((a, b) => b.at - a.at);
  const items: NotificationFeedItem[] = [];
  let previousGroup: NotificationTemporalGroup | null = null;
  const place = (
    item: NotificationFeedRowItem | NotificationFeedOtherItem,
    at: number | undefined,
  ): void => {
    if (at !== undefined) {
      const group = classifyGroup(at);
      if (group !== previousGroup) {
        items.push({
          kind: "separator",
          key: `separator:${group}:${item.feedId}`,
          group,
        });
        previousGroup = group;
      }
    }
    items.push(item);
  };
  for (const feedId of ids) {
    const createdAt = createdAtByFeedId.get(feedId);
    while (
      createdAt !== undefined &&
      waiting.length > 0 &&
      waiting[0].at > createdAt
    ) {
      const other = waiting.shift();
      if (other !== undefined) place(otherItem(other.feedId), other.at);
    }
    place(
      {
        kind: "row",
        key: feedId,
        feedId,
        departing: false,
        highlightRelocation: relocatedIds.has(feedId),
      },
      createdAt,
    );
  }
  for (const other of waiting) place(otherItem(other.feedId), other.at);
  const groups = new Set(
    items.flatMap((item) => (item.kind === "separator" ? [item.group] : [])),
  );
  if (input.suppressSoleEarlier && groups.size === 1 && groups.has("earlier")) {
    return items.filter((item) => item.kind !== "separator");
  }
  return items;
}

function rowsToHold(
  previous: readonly NotificationFeedItem[],
  nextKeys: ReadonlySet<string>,
  mountedKeys: ReadonlySet<string>,
): NotificationFeedRowItem[] {
  const held: NotificationFeedRowItem[] = [];
  for (const item of previous) {
    if (item.kind !== "row" || nextKeys.has(item.key)) continue;
    if (!item.departing && !mountedKeys.has(item.key)) continue;
    held.push({
      kind: "row",
      key: item.key,
      feedId: item.feedId,
      departing: true,
      highlightRelocation: false,
    });
  }
  return held;
}

/** The nearest earlier item that is still in the next list, if any. */
function survivingAnchor(
  previous: readonly NotificationFeedItem[],
  key: string,
  nextKeys: ReadonlySet<string>,
): string | null {
  const index = previous.findIndex((item) => item.key === key);
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = previous[cursor];
    if (nextKeys.has(candidate.key)) return candidate.key;
  }
  return null;
}

/**
 * Keeps rows that were on screen and have just left the list, in the slot
 * they occupied, so their exit can play. Rows that were not mounted — scrolled
 * out of the window — are dropped immediately. Returns `next` itself when
 * nothing is leaving.
 */
export function holdDepartingRows(
  previous: readonly NotificationFeedItem[],
  next: readonly NotificationFeedItem[],
  mountedKeys: ReadonlySet<string>,
): readonly NotificationFeedItem[] {
  const nextKeys = new Set(next.map((item) => item.key));
  const held = rowsToHold(previous, nextKeys, mountedKeys);
  if (held.length === 0) return next;
  const after = new Map<string | null, NotificationFeedRowItem[]>();
  for (const row of held) {
    const anchor = survivingAnchor(previous, row.key, nextKeys);
    const group = after.get(anchor);
    if (group === undefined) after.set(anchor, [row]);
    else group.push(row);
  }
  const placed: NotificationFeedItem[] = [];
  const leading = after.get(null);
  if (leading !== undefined) placed.push(...leading);
  for (const item of next) {
    placed.push(item);
    const followers = after.get(item.key);
    if (followers !== undefined) placed.push(...followers);
  }
  return placed;
}

/**
 * The calendar group whose in-flow separator has scrolled off the mounted
 * window and would be stuck under the section header. `null` when that
 * separator is still mounted (it sticks on its own) or none has reached the
 * sticky line.
 */
export function stuckTemporalGroup(input: {
  readonly separators: ReadonlyArray<NotificationFeedSeparatorPlacement>;
  readonly mountedKeys: ReadonlySet<string>;
  readonly measurements: readonly { readonly start: number }[];
  readonly itemCount: number;
  readonly scrollOffsetPx: number;
  readonly stickyOffsetPx: number;
}): NotificationTemporalGroup | null {
  const { separators, mountedKeys, measurements, itemCount } = input;
  if (separators.length === 0 || measurements.length < itemCount) return null;
  const line = input.scrollOffsetPx + input.stickyOffsetPx;
  let active: NotificationFeedSeparatorItem | null = null;
  for (const entry of separators) {
    if (measurements[entry.index].start > line) break;
    active = entry.item;
  }
  if (active === null || mountedKeys.has(active.key)) return null;
  return active.group;
}

/** Index and 1-based set position of every row that is still in the list. */
export function feedRowPlacement(
  items: readonly NotificationFeedItem[],
): NotificationFeedRowPlacement {
  const indexByFeedId = new Map<string, number>();
  const positionByFeedId = new Map<string, number>();
  const separators: NotificationFeedSeparatorPlacement[] = [];
  let setSize = 0;
  items.forEach((item, index) => {
    if (item.kind === "separator") {
      separators.push({ index, item });
      return;
    }
    if (item.kind === "row" && item.departing) return;
    setSize += 1;
    indexByFeedId.set(item.feedId, index);
    positionByFeedId.set(item.feedId, setSize);
  });
  return { indexByFeedId, positionByFeedId, setSize, separators };
}
