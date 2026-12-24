import { create } from "zustand";
import {
  DEFAULT_APPEARANCE_SECTION,
  type AppearanceSectionId,
} from "@/components/settings/appearance/appearance-sections";
import {
  LAYOUT_PRESETS,
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

/** A move of the page that `request` made, and the section it was made from. */
interface LandingMove {
  readonly request: SettingsRevealRequest;
  readonly from: AppearanceSectionId;
}

/**
 * Which section Appearance & layout shows. The tab is the one that holds it.
 *
 * In a store rather than component state so the page can move to another
 * Settings surface - the modal opened as a tab, a phone's page widened into the
 * modal - and still show what the person was reading.
 */
export interface AppearancePageState {
  readonly section: AppearanceSectionId;
  /** The person's own pick, which no landing can take back. */
  readonly setSection: (section: AppearanceSectionId) => void;
  /** The moves landings have made since that pick, oldest first. */
  readonly moves: ReadonlyArray<LandingMove>;
  readonly landOn: (
    request: SettingsRevealRequest,
    section: AppearanceSectionId,
  ) => void;
  /**
   * Undoes the move `request` made, for one whose Settings never opened. A
   * kept Settings tab is already mounted, so it has moved by then. Leaves the
   * page alone once the person or a newer landing has moved it on.
   */
  readonly takeBack: (request: SettingsRevealRequest) => void;
  /** The landing a link to the retired Layout page made, while its visit lasts. */
  readonly retiredVisit: SettingsRevealRequest | null;
  /**
   * Set while Settings moves between surfaces, so the closing one's unmount is
   * not a close. The surface that takes over ends it as it mounts.
   */
  readonly handoffPending: boolean;
  readonly beginHandoff: () => void;
  readonly endHandoff: () => void;
  readonly reset: () => void;
}

const INITIAL_STATE = {
  section: DEFAULT_APPEARANCE_SECTION,
  moves: [],
  retiredVisit: null,
  handoffPending: false,
} as const;

export const useAppearancePageStore = create<AppearancePageState>((set) => ({
  ...INITIAL_STATE,
  setSection: (section) => set({ section, moves: [] }),
  landOn: (request, section) =>
    set((state) =>
      state.section === section
        ? state
        : {
            section,
            moves: [...state.moves, { request, from: state.section }],
          },
    ),
  takeBack: (request) =>
    set((state) => {
      const newest = state.moves.at(-1);
      if (newest?.request !== request) return state;
      return { section: newest.from, moves: state.moves.slice(0, -1) };
    }),
  beginHandoff: () => set({ handoffPending: true }),
  endHandoff: () => set({ handoffPending: false }),
  reset: () => set({ ...INITIAL_STATE }),
}));

/** Lands the page where the retired Layout page opened, for one visit. */
export function openRetiredLayout(): void {
  useAppearancePageStore.setState({
    retiredVisit: useSettingsSearchStore
      .getState()
      .requestPlace("appearance", LAYOUT_PRESETS),
  });
}

/**
 * Ends that visit when the phone's Settings page is left. The app can keep the
 * page mounted, and coming back to it is not following the link again.
 */
export function endRetiredLayoutVisit(): void {
  const { retiredVisit, handoffPending, takeBack } =
    useAppearancePageStore.getState();
  if (retiredVisit === null || handoffPending) return;
  useAppearancePageStore.setState({ retiredVisit: null });
  useSettingsSearchStore.getState().clearReveal(retiredVisit);
  takeBack(retiredVisit);
}
