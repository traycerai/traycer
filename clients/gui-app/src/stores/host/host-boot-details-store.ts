import { create } from "zustand";

interface HostBootDetailsState {
  readonly open: boolean;
  // `this: void` because consumers SELECT these off the store
  // (`useHostBootDetailsStore((s) => s.setOpen)`), which detaches them from
  // the object they were declared on.
  setOpen(this: void, open: boolean): void;
  reset(this: void): void;
}

/**
 * Whether a failed start's `Show details` disclosure is expanded.
 *
 * Store-scoped rather than component-scoped because the gate's failure card and
 * the window narrator's draw the same disclosure in different React trees, so
 * one replacing the other would snap an open log shut.
 *
 * Keep the disclosure local to this launch so the next start does not
 * open a debug log unprompted. Reset between tests.
 */
export const useHostBootDetailsStore = create<HostBootDetailsState>((set) => ({
  open: false,
  setOpen: (open) => {
    set({ open });
  },
  reset: () => {
    set({ open: false });
  },
}));
