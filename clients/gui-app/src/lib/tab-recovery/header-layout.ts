import { z } from "zod";
import {
  createLayoutItem,
  findStripItemForRef,
  flattenStripItemRefs,
  reorderStripItem,
  tabRefKey,
  type CanSplitRef,
  type PersistedTabStripLayout,
  type SplitStripItem,
} from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";

// Keep journal parsing independent of the UI registry's source-store imports.
// This mapping must cover every registered kind, checked against its type.
const persistedKinds = {
  epic: "epic",
  draft: "draft",
  history: "history",
  "sample-workspace": "sample-workspace",
  settings: "settings",
} as const satisfies { [Kind in TabRef["kind"]]: Kind };

const { "sample-workspace": _sample, ...recoverableKinds } = persistedKinds;
const refSchema = z.object({ kind: z.enum(recoverableKinds), id: z.string() });
const sideSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tab"), ref: refSchema }),
  z.object({ kind: z.literal("empty") }),
  z.object({
    kind: z.literal("unavailable"),
    previousRef: refSchema,
    label: z.string(),
  }),
]);
// A split this build cannot read (a side naming a kind it no longer opens) is
// dropped on its own: the tab still comes back, outside a split.
export const closedHeaderPlacementSchema = z.object({
  split: z
    .object({
      kind: z.literal("split"),
      id: z.string(),
      left: sideSchema,
      right: sideSchema,
      focusedSide: z.enum(["left", "right"]),
      routeBackingSide: z.enum(["left", "right"]),
      leftRatio: z.number().gt(0).lt(1),
    })
    .optional()
    .catch(undefined),
});
export interface ClosedHeaderPlacement {
  readonly split?: SplitStripItem;
}
export interface ClosedHeaderLocation {
  readonly index: number;
  readonly placement?: ClosedHeaderPlacement;
}
export interface HeaderLayoutRecovery extends ClosedHeaderLocation {
  readonly ref: TabRef;
}

/** Capture only this tab's presentation; content remains owned by its store. */
export function captureHeaderLocation(
  layout: PersistedTabStripLayout,
  ref: TabRef,
  fallbackIndex: number,
): ClosedHeaderLocation {
  const item = findStripItemForRef(layout, ref);
  if (item === null) return { index: fallbackIndex };
  return {
    index: layout.items.indexOf(item),
    ...(item.kind === "split" ? { placement: { split: item } } : {}),
  };
}

function restoreSplit(
  layout: PersistedTabStripLayout,
  recovery: HeaderLayoutRecovery,
  canSplitRef: CanSplitRef,
): PersistedTabStripLayout {
  const split = recovery.placement?.split;
  if (split === undefined) return layout;
  const refs = flattenStripItemRefs(split);
  if (!refs.some((ref) => tabRefKey(ref) === tabRefKey(recovery.ref)))
    return layout;
  if (refs.some((ref) => !canSplitRef(ref))) return layout;
  // A reused split or a peer paired elsewhere belongs to the user's newer layout.
  if (layout.items.some((item) => item.id === split.id)) return layout;
  const members = refs.map((ref) => findStripItemForRef(layout, ref));
  if (members.some((item) => item?.kind !== "tab")) return layout;
  const memberIds = new Set(
    members.flatMap((item) => (item === null ? [] : [item.id])),
  );
  const insertionIndex = layout.items.findIndex((item) =>
    memberIds.has(item.id),
  );
  const retained = layout.items.filter((item) => !memberIds.has(item.id));
  return {
    ...layout,
    items: [
      ...retained.slice(0, insertionIndex),
      split,
      ...retained.slice(insertionIndex),
    ],
    activeItemId:
      layout.activeItemId !== null && memberIds.has(layout.activeItemId)
        ? split.id
        : layout.activeItemId,
  };
}

/** Restore the closed items together, so each original split occupies one slot. */
export function restoreHeaderLayout(
  current: PersistedTabStripLayout,
  items: readonly HeaderLayoutRecovery[],
  canSplitRef: CanSplitRef,
): PersistedTabStripLayout {
  const additions = items.filter(
    (item) => findStripItemForRef(current, item.ref) === null,
  );
  let layout = current;
  for (const item of additions.toSorted((a, b) => a.index - b.index)) {
    layout = createLayoutItem(layout, item.ref);
  }
  for (const item of additions)
    layout = restoreSplit(layout, item, canSplitRef);
  const placedIds = new Set<string>();
  for (const item of additions.toSorted((a, b) => a.index - b.index)) {
    const placed = findStripItemForRef(layout, item.ref);
    if (placed === null || placedIds.has(placed.id)) continue;
    placedIds.add(placed.id);
    // A surviving partner may have moved since close; restore beside it without
    // undoing that move. Entirely recovered items use their original positions.
    if (
      placed.kind === "split" &&
      flattenStripItemRefs(placed).some(
        (ref) => findStripItemForRef(current, ref) !== null,
      )
    )
      continue;
    const from = layout.items.indexOf(placed);
    layout = reorderStripItem(layout, {
      itemId: placed.id,
      targetIndex: from < item.index ? item.index + 1 : item.index,
    });
  }
  return layout;
}
