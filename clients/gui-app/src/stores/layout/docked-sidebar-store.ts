import { create } from "zustand";

/**
 * Whether the person has the sidebar docked beside the content on a screen that
 * starts with it hidden (`mobileSidebarStartsOpen`). Set by the sidebar buttons
 * alone; the swipe slides it over the content instead, which is
 * `useMobileNavStore`. Not persisted: the app starts with it hidden.
 */
interface DockedSidebarState {
  readonly docked: boolean;
  readonly setDocked: (docked: boolean) => void;
}

export const useDockedSidebarStore = create<DockedSidebarState>((set) => ({
  docked: false,
  setDocked: (docked) => {
    set({ docked });
  },
}));
