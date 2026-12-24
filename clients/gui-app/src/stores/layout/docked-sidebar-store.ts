import { create } from "zustand";

/**
 * Whether the person has the open Duo's sidebar docked beside the content. Set
 * by the sidebar buttons alone; the swipe slides it over the content instead,
 * which is `useMobileNavStore`. Not persisted: the app starts with it hidden.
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
