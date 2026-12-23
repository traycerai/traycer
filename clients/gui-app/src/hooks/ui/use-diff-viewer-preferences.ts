import { useCallback, useMemo, useState, type RefCallback } from "react";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import type {
  DiffViewerPreferences,
  DiffViewerPreferencesPatch,
} from "@/lib/diff/diff-viewer-preferences";
import { useSettingsStore } from "@/stores/settings/settings-store";

/** Below this much of its own width a tile has no room for two columns. */
export const COMPACT_DIFF_TILE_WIDTH_PX = 1100;

const NO_PICK: DiffViewerPreferencesPatch = {};

/**
 * The layout picked in the toolbar of each compact tile, by tile instance. A
 * pane tab that is not in front unmounts its diff, so the pick has to outlive
 * the component.
 */
const compactPicks = new Map<string, DiffViewerPreferencesPatch>();

export interface TileDiffViewer {
  /** What the tile and its toolbar draw with. */
  readonly preferences: DiffViewerPreferences;
  readonly patchPreferences: (patch: DiffViewerPreferencesPatch) => void;
  /** Goes on the tile's root, whose width decides. */
  readonly measureTile: RefCallback<HTMLElement>;
}

/**
 * The diff viewer preferences a tile RENDERS with. Every git, pull request and
 * snapshot diff tile calls this once, above both its toolbar and its body, so
 * the two agree; the settings doors keep reading the store, because they edit
 * the stored choice.
 *
 * A window narrower than the mobile breakpoint always draws one column, and
 * its toolbar has no layout toggle. Rotating or widening the window is the way
 * back to the stored choice.
 *
 * In a wider window, a tile under {@link COMPACT_DIFF_TILE_WIDTH_PX} opens as
 * one column with wrapped lines whatever is stored. Its toolbar still offers
 * both choices, and what is picked there is this tile's alone until the tile is
 * wide again, where the stored preferences draw and the toolbar edits them.
 */
export function useTileDiffViewer(tileInstanceId: string): TileDiffViewer {
  const stored = useSettingsStore((s) => s.diffViewerPreferences);
  const patchStored = useSettingsStore((s) => s.patchDiffViewerPreferences);
  const narrowWindow = useIsNarrowWindow();
  const [narrowTile, setNarrowTile] = useState(false);
  const [pick, setPick] = useState(
    () => compactPicks.get(tileInstanceId) ?? NO_PICK,
  );
  const compact = narrowTile && !narrowWindow;

  const measureTile = useCallback(
    (tile: HTMLElement) => {
      const measure = (): void => {
        const width = tile.offsetWidth;
        // A hidden tile measures zero. Swapping the layout under the caret
        // would drop it, so leaving the editor measures instead.
        if (width === 0 || holdsDiffCaret(tile)) return;
        const narrow = width < COMPACT_DIFF_TILE_WIDTH_PX;
        setNarrowTile(narrow);
        if (narrow) return;
        compactPicks.delete(tileInstanceId);
        setPick(NO_PICK);
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(tile);
      tile.addEventListener("focusout", measure);
      return () => {
        observer.disconnect();
        tile.removeEventListener("focusout", measure);
      };
    },
    [tileInstanceId],
  );

  const patchPreferences = useCallback(
    (patch: DiffViewerPreferencesPatch): void => {
      if (compact && ("mode" in patch || "wordWrap" in patch)) {
        const next = { ...pick, ...patch };
        compactPicks.set(tileInstanceId, next);
        setPick(next);
        return;
      }
      patchStored(patch);
    },
    [compact, patchStored, pick, tileInstanceId],
  );

  const preferences = useMemo<DiffViewerPreferences>(() => {
    if (compact) return { ...stored, mode: "unified", wordWrap: true, ...pick };
    return narrowWindow && stored.mode !== "unified"
      ? { ...stored, mode: "unified" }
      : stored;
  }, [compact, narrowWindow, pick, stored]);

  return useMemo<TileDiffViewer>(
    () => ({ preferences, patchPreferences, measureTile }),
    [patchPreferences, preferences, measureTile],
  );
}

/** Whether the caret is in this tile's diff editor, inside its shadow root. */
function holdsDiffCaret(tile: HTMLElement): boolean {
  const host = document.activeElement;
  const focused = host?.shadowRoot?.activeElement;
  return (
    tile.contains(host) &&
    focused instanceof HTMLElement &&
    focused.isContentEditable
  );
}
