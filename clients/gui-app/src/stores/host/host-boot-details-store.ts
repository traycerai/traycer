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
 * DELIBERATELY NOT PERSISTED. This is a debugging affordance for the launch in
 * front of you, not a preference: carrying it across app restarts would greet
 * the next cold start with an expanded log tail nobody asked for. `reset` is
 * for tests, which must not inherit one case's expansion.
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
