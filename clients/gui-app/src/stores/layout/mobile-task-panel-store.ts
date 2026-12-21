import { create } from "zustand";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";

interface MobileTaskPanelState {
  /**
   * The view tab whose panel is open as the phone's drawer, or is to open as
   * soon as its task is on screen; `null` while none is.
   */
  readonly openTabId: string | null;
  /**
   * Opening closes the tab's Switch tab sheet: the two are never open
   * together. Each sheet opener closes this drawer in turn.
   */
  readonly setOpen: (tabId: string, open: boolean) => void;
}

export const useMobileTaskPanelStore = create<MobileTaskPanelState>()(
  (set) => ({
    openTabId: null,
    setOpen: (tabId, open) => {
      if (open) useMobileSwitcherStore.getState().setOpen(tabId, false);
      set((state) => {
        if (open)
          return state.openTabId === tabId ? state : { openTabId: tabId };
        return state.openTabId === tabId ? { openTabId: null } : state;
      });
    },
  }),
);
