/**
 * Persisted width of the communication-graph detail panel.
 *
 * All tiles share width and directory visibility. In a side-by-side layout,
 * the resize handle follows the CSS cap of half the tile or 640 px,
 * whichever is smaller, so the canvas keeps at least half the tile.
 */
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";

/** Matches the shell's previous fixed cap (`max-w-sm`), so nothing moves for
 * a user who never drags. */
export const DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX = 384;
export const MIN_COMM_GRAPH_PANEL_WIDTH_PX = 280;
export const MAX_COMM_GRAPH_PANEL_WIDTH_PX = 640;

/** The persisted blob as something readable, without trusting a field of it. */
function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) return {};
  return { ...value };
}

export function clampCommGraphPanelWidthPx(widthPx: number): number {
  if (!Number.isFinite(widthPx)) return DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX;
  return Math.min(
    MAX_COMM_GRAPH_PANEL_WIDTH_PX,
    Math.max(MIN_COMM_GRAPH_PANEL_WIDTH_PX, Math.round(widthPx)),
  );
}

interface CommGraphPanelStore {
  readonly panelWidthPx: number;
  readonly setPanelWidthPx: (widthPx: number) => void;
  /**
   * Open by default - a scaled office is unreadable without the list of who is
   * in it, and a person who does not want it closes it once.
   */
  readonly directoryOpen: boolean;
  readonly setDirectoryOpen: (open: boolean) => void;
}

const PERSIST_KEY = persistKey(STORE_KEYS.commGraphPanel);

export const useCommGraphPanelStore = create<CommGraphPanelStore>()(
  persistRouted(
    (set) => ({
      panelWidthPx: DEFAULT_COMM_GRAPH_PANEL_WIDTH_PX,

      setPanelWidthPx: (widthPx) =>
        set((state) => {
          const next = clampCommGraphPanelWidthPx(widthPx);
          if (next === state.panelWidthPx) return state;
          return { panelWidthPx: next };
        }),

      directoryOpen: true,

      setDirectoryOpen: (open) =>
        set((state) =>
          state.directoryOpen === open ? state : { directoryOpen: open },
        ),
    }),
    {
      ...basePersistOptions(PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({
        panelWidthPx: state.panelWidthPx,
        directoryOpen: state.directoryOpen,
      }),
      merge: (persisted, current) => {
        const stored = asRecord(persisted);
        const widthPx = stored.panelWidthPx;
        const directoryOpen = stored.directoryOpen;
        return {
          ...current,
          panelWidthPx:
            typeof widthPx === "number"
              ? clampCommGraphPanelWidthPx(widthPx)
              : current.panelWidthPx,
          // Invalid persisted values preserve the current visibility.
          directoryOpen:
            typeof directoryOpen === "boolean"
              ? directoryOpen
              : current.directoryOpen,
        };
      },
    },
  ),
);

export function useCommGraphPanelWidthPx(): number {
  return useCommGraphPanelStore((state) => state.panelWidthPx);
}

export function useCommGraphDirectoryOpen(): boolean {
  return useCommGraphPanelStore((state) => state.directoryOpen);
}
