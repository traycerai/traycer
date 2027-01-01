import type { LayoutArrangement } from "@/lib/layout/layout-arrangement";
import type { LayoutPresetId } from "@/lib/layout/layout-presets";
import type { LayoutOverrides, LayoutValues } from "@/lib/layout/layout-values";
import type { RegionId } from "@/lib/layout/region-id";

/**
 * The diff, editor and history share a store-independent snapshot.
 * LayoutStoreState holds the live one. Discard restores all three fields.
 * Presets leave arrangement alone, so compare it with shipped defaults
 * and styles with the applied preset. Derive effective values on demand.
 */
export interface LayoutSnapshot {
  readonly basePreset: LayoutPresetId;
  readonly overrides: LayoutOverrides;
  readonly arrangement: LayoutArrangement;
}

/** Several regions' patches applied as ONE write, one render and one undo step. */
export type LayoutValuePatches = {
  readonly [K in RegionId]?: Partial<LayoutValues[K]>;
};
