import {
  findStripItemForRef,
  flattenStripItemRefs,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";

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
