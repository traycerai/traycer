import { useMemo } from "react";
import {
  areRailsEqual,
  panelVisibilityOverridesFromValues,
  railRegionForLeftPanelId,
  railVisibilityFor,
  type RailEntry,
} from "@/lib/layout/rail";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import {
  writeArrangement,
  writeArrangementField,
} from "@/lib/layout/arrangement-gestures";
import {
  unstackRailPanel,
  type EdgeSide,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import type {
  RailPanelId,
  PanelVisibilityOverrideById,
} from "@/lib/left-panel-ids";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";

/**
 * Read rail order and membership from the layout store so a specimen
 * preview cannot change which panels mount.
 *
 * Record visibility gestures here for every caller. During editing,
 * watchExternalLayoutWrites rebases unrecorded changes as external,
 * preventing Undo and Discard. Outside editing recordGesture passes
 * the write through.
 */
export function useLayoutRail(): ReadonlyArray<RailEntry> {
  return useLayoutStore((state) => state.arrangement.rail);
}

/** The whole arrangement, for the non-React commit layer (canvas DnD). */
export function currentLayoutArrangement(): LayoutArrangement {
  return useLayoutStore.getState().arrangement;
}

/**
 * The rail regions' three-state `shown` as the sparse show/hide map every
 * sidebar render path already reads (`isLeftPanelVisible`).
 */
export function usePanelVisibilityOverrides(): PanelVisibilityOverrideById {
  const basePreset = useLayoutStore((state) => state.basePreset);
  const overrides = useLayoutStore((state) => state.overrides);
  return useMemo(
    () =>
      panelVisibilityOverridesFromValues(
        effectiveLayoutValues(basePreset, overrides),
      ),
    [basePreset, overrides],
  );
}

/**
 * A new rail order written back, in one write.
 *
 * Guarded, so a drop that lands a panel back where it already was writes
 * nothing and spends no undo step on it.
 */
export function applyRail(nextRail: ReadonlyArray<RailEntry>): void {
  const arrangement = useLayoutStore.getState().arrangement;
  if (areRailsEqual(arrangement.rail, nextRail)) return;
  useLayoutStore.getState().setArrangement({ ...arrangement, rail: nextRail });
}

/**
 * Pass null when the panel's own presence rule already matches the choice.
 * Clear the override because storing auto would pin a preference against
 * future preset changes.
 */
export function setRailVisibilityOverride(
  panelId: RailPanelId,
  override: boolean | null,
): void {
  const regionId = railRegionForLeftPanelId(panelId);
  useLayoutEditorStore.getState().recordGesture(() => {
    if (override === null) {
      useLayoutStore.getState().clearRegionValues(regionId, ["shown"]);
      return;
    }
    useLayoutStore
      .getState()
      .setRegionValues(regionId, { shown: railVisibilityFor(override) });
  });
}

/**
 * One panel taken out of its stack from the rail's own menu (L-181), as one
 * recorded gesture: an Undo step in a session, a plain write at rest.
 */
export function unstackRailMember(panelId: RailPanelId): void {
  const arrangement = useLayoutStore.getState().arrangement;
  const next = unstackRailPanel(arrangement, railRegionForLeftPanelId(panelId));
  if (next !== arrangement) writeArrangement(next);
}

/** Use the shared placement writer for moves from the rail menu. */
export function setSidebarSide(side: EdgeSide): void {
  writeArrangementField("sidebarSide", side);
}
