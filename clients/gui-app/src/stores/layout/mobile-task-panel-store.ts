import { create } from "zustand";

interface MobileTaskPanelState {
  /**
   * The view tab whose panel is open as the phone's drawer, or is to open as
   * soon as its task is on screen; `null` while none is.
   */
  readonly openTabId: string | null;
  readonly setOpen: (tabId: string, open: boolean) => void;
}

export const useMobileTaskPanelStore = create<MobileTaskPanelState>()(
  (set) => ({
    openTabId: null,
    setOpen: (tabId, open) => {
      set((state) => {
        if (open)
          return state.openTabId === tabId ? state : { openTabId: tabId };
        return state.openTabId === tabId ? { openTabId: null } : state;
      });
    },
  }),
);
