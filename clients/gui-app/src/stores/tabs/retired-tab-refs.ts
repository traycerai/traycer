import {
  findStripItemForRef,
  flattenStripItemRefs,
  tabItemId,
  type PersistedTabStripLayout,
  type SplitSide,
  type StripItem,
} from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";

/**
 * Tab kinds a saved layout can still name although no surface opens them.
 * Parsing drops their refs as it drops any unknown kind's; what is left to
 * decide is where a layout whose active item held only such refs lands.
 */
const RETIRED_TAB_KINDS: ReadonlySet<string> = new Set(["bot", "tracy"]);

/**
 * `layout` moved off an active item that held nothing but retired refs: onto
 * the item of the most recent task in its activation history, else Home
 * (`null`). `raw` is the payload `layout` was parsed from, the only place the
 * dropped refs can still be seen. Any other layout is returned unchanged.
 */
export function withoutRetiredActiveItem(
  layout: PersistedTabStripLayout,
  raw: Record<string, unknown>,
): PersistedTabStripLayout {
  if (!rawActiveItemHeldRetiredRef(raw)) return layout;
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  if (active !== undefined && flattenStripItemRefs(active).length > 0) {
    return layout;
  }
  const taskItem =
    (layout.activationHistory ?? [])
      .filter((ref) => ref.kind === "epic")
      .map((ref) => findStripItemForRef(layout, ref))
      .find((item) => item !== null) ?? null;
  return { ...layout, activeItemId: taskItem === null ? null : taskItem.id };
}

/**
 * `layout` with every split that had a retired side collapsed: to a tab of
 * the surviving side, which keeps the split's place and, if the split was
 * active, the focus; or, when nothing on it survives, to nothing. `raw` is
 * the payload `layout` was parsed from. A split that never held a retired ref
 * keeps an empty side it was saved with.
 */
export function withRetiredSplitSidesCollapsed(
  layout: PersistedTabStripLayout,
  raw: Record<string, unknown>,
): PersistedTabStripLayout {
  const rawItems: ReadonlyArray<unknown> = Array.isArray(raw.items)
    ? raw.items
    : [];
  const retiredSplitIds = new Set(
    rawItems
      .filter(
        (item): item is Record<string, unknown> =>
          isRecord(item) &&
          item.kind === "split" &&
          (isRetiredSide(item.left) || isRetiredSide(item.right)),
      )
      .map((item) => (typeof item.id === "string" ? item.id : "split")),
  );
  if (retiredSplitIds.size === 0) return layout;
  let activeItemId = layout.activeItemId;
  const items = layout.items.flatMap((item): ReadonlyArray<StripItem> => {
    if (item.kind !== "split" || !retiredSplitIds.has(item.id)) return [item];
    const survivor = survivingRef(item.left) ?? survivingRef(item.right);
    if (survivor === null) return [];
    const collapsed: StripItem = {
      kind: "tab",
      id: tabItemId(survivor),
      ref: survivor,
    };
    if (activeItemId === item.id) activeItemId = collapsed.id;
    return [collapsed];
  });
  return { ...layout, items, activeItemId };
}

function survivingRef(side: SplitSide): TabRef | null {
  return side.kind === "tab" ? side.ref : null;
}

function rawActiveItemHeldRetiredRef(raw: Record<string, unknown>): boolean {
  if (!Array.isArray(raw.items)) return false;
  const active: unknown = raw.items.find(
    (item: unknown) => isRecord(item) && item.id === raw.activeItemId,
  );
  if (!isRecord(active)) return false;
  if (active.kind === "tab") return isRetiredRef(active.ref);
  if (active.kind !== "split") return false;
  return isRetiredSide(active.left) || isRetiredSide(active.right);
}

function isRetiredSide(side: unknown): boolean {
  if (!isRecord(side)) return false;
  if (side.kind === "tab") return isRetiredRef(side.ref);
  if (side.kind === "unavailable") return isRetiredRef(side.previousRef);
  return false;
}

function isRetiredRef(ref: unknown): boolean {
  return (
    isRecord(ref) &&
    typeof ref.kind === "string" &&
    RETIRED_TAB_KINDS.has(ref.kind)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
