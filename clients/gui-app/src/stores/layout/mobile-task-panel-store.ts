import { create } from "zustand";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";

interface MobileTaskPanelState {
  /**
   * The view tab whose panel is open as the phone's drawer, or is to open as
   * soon as its task is on screen; `null` while none is.
   */
  readonly openTabId: string | null;
  /**
   * The tile whose own header opened the drawer, where two tiles show: a pick
   * lands in that tile. `null` while the drawer is closed, and for every other
   * way to open it.
   */
  readonly openedFrom: MobileTileSlot | null;
  readonly setOpen: (tabId: string, open: boolean) => void;
  /** Opens the drawer from the header of the tile in `slot`. */
  readonly openFrom: (tabId: string, slot: MobileTileSlot) => void;
}

export const useMobileTaskPanelStore = create<MobileTaskPanelState>()(
  (set) => ({
    openTabId: null,
    openedFrom: null,
    setOpen: (tabId, open) =>
      set((state) => {
        if ((state.openTabId === tabId) === open) return state;
        return { openTabId: open ? tabId : null, openedFrom: null };
      }),
    openFrom: (tabId, slot) => set({ openTabId: tabId, openedFrom: slot }),
  }),
);
