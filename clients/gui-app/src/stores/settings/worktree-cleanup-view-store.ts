import { create } from "zustand";

/**
 * Keep this view transient so Settings starts on inventory. Shared section
 * paths need no extra parameter. A focused run may have expired, in which
 * case history opens on the list.
 */
export type WorktreeCleanupView = "settings" | "cleanupHistory";

interface WorktreeCleanupViewState {
  readonly view: WorktreeCleanupView;
  /** The run to scroll to and expand once history mounts. */
  readonly focusedRunId: string | null;
  /**
   * Optional one-shot request to open the cleanup policy. Bind it to the
   * requested host so a missing chip cannot pass it to another machine.
   */
  readonly autoCleanupFocusHostId: string | null;
  readonly openHistory: (focusedRunId: string | null) => void;
  readonly closeHistory: () => void;
  /** Clear after use to avoid reopening a run on re-entry. */
  readonly clearFocusedRun: () => void;
  readonly requestAutoCleanupFocus: (hostId: string) => void;
  readonly clearAutoCleanupFocus: () => void;
}

export const useWorktreeCleanupViewStore = create<WorktreeCleanupViewState>(
  (set) => ({
    view: "settings",
    focusedRunId: null,
    autoCleanupFocusHostId: null,
    // Leaving inventory invalidates any pending policy request.
    openHistory: (focusedRunId) =>
      set({
        view: "cleanupHistory",
        focusedRunId,
        autoCleanupFocusHostId: null,
      }),
    closeHistory: () => set({ view: "settings", focusedRunId: null }),
    clearFocusedRun: () => set({ focusedRunId: null }),
    requestAutoCleanupFocus: (hostId) =>
      set({ autoCleanupFocusHostId: hostId }),
    clearAutoCleanupFocus: () => set({ autoCleanupFocusHostId: null }),
  }),
);

/** Route both notification destinations through one entry point. */
export function selectWorktreeCleanupView(
  view: WorktreeCleanupView,
  focusedRunId: string | null,
): void {
  const store = useWorktreeCleanupViewStore.getState();
  if (view === "cleanupHistory") {
    store.openHistory(focusedRunId);
    return;
  }
  store.closeHistory();
}
