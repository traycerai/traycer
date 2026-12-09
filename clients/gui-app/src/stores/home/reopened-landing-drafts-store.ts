import { create } from "zustand";

interface ReopenedLandingDraftsState {
  readonly ids: ReadonlySet<string>;
  readonly markReopened: (id: string) => void;
}

/**
 * The start-page drafts this window reopened from a Drafts list. A draft
 * opened for one machine (`LandingDraftTab.namedHostId`) keeps that
 * machine's box at its first open; reopened, it offers "Start a sandbox" and
 * "Connect a computer" when the machine is away, like any other draft. A
 * fact about the open, so never saved with the draft.
 */
export const useReopenedLandingDraftsStore = create<ReopenedLandingDraftsState>(
  (set) => ({
    ids: new Set<string>(),
    markReopened: (id) =>
      set((state) =>
        state.ids.has(id) ? state : { ids: new Set([...state.ids, id]) },
      ),
  }),
);
