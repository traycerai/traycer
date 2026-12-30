import { create } from "zustand";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";

interface MobileTaskPanelState {
  /**
   * The view tab whose panel is open as the phone's drawer, or is to open as
   * soon as its task is on screen; `null` while none is.
   */
  readonly openTabId: string | null;
  /**
   * The tile whose own header opened the drawer, or whose artifact's comments it
   * was opened for, where two tiles show: a pick lands in that tile. `null` while
   * the drawer is closed, and for every other way to open it.
   */
  readonly openedFrom: MobileTileSlot | null;
  /**
   * The artifact whose comments the drawer was opened for, whose tile may still
   * be on its way: the drawer does not give way to it. `null` while the drawer
   * is closed, and for every other way to open it.
   */
  readonly openedForArtifactId: string | null;
  readonly setOpen: (tabId: string, open: boolean) => void;
  /** Opens the drawer from the header of the tile in `slot`. */
  readonly openFrom: (tabId: string, slot: MobileTileSlot) => void;
  /**
   * Opens the drawer for the comments of this artifact, which the tile in
   * `slot` shows; `null` while none does, and a drawer already open stays.
   */
  readonly openForArtifact: (
    tabId: string,
    artifactId: string,
    slot: MobileTileSlot | null,
  ) => void;
}

export const useMobileTaskPanelStore = create<MobileTaskPanelState>()(
  (set) => ({
    openTabId: null,
    openedFrom: null,
    openedForArtifactId: null,
    setOpen: (tabId, open) =>
      set((state) => {
        if ((state.openTabId === tabId) === open) return state;
        return {
          openTabId: open ? tabId : null,
          openedFrom: null,
          openedForArtifactId: null,
        };
      }),
    openFrom: (tabId, slot) =>
      set({ openTabId: tabId, openedFrom: slot, openedForArtifactId: null }),
    openForArtifact: (tabId, artifactId, slot) =>
      set((state) => ({
        openTabId: tabId,
        openedFrom:
          slot ?? (state.openTabId === tabId ? state.openedFrom : null),
        openedForArtifactId: artifactId,
      })),
  }),
);
