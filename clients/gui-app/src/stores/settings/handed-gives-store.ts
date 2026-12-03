import { create } from "zustand";

/**
 * A give whose computer's card unmounted before its ending was known: the
 * computer left this person's list at its change of hands, or the person went
 * elsewhere. The app-wide watcher (`EnvironmentSheetsHost`) says once that it
 * did not finish, and nothing when it did. A card for the same computer and
 * sign-in that mounts again takes it back and shows it as before.
 */
export interface HandedGive {
  /** The card's own key: the computer and the sign-in it was given under. */
  readonly holder: string;
  readonly hostId: string;
  readonly userId: string;
  readonly environmentId: string;
  readonly teamId: string;
  readonly teamLabel: string;
  /** The receipt's line, as the card would show it. */
  readonly line: string;
  /** Null when the start's answer was lost. */
  readonly attemptId: string | null;
}

interface HandedGivesState {
  readonly gives: readonly HandedGive[];
  readonly hand: (give: HandedGive) => void;
  /** Takes back the give a card for `holder` handed over, if any. */
  readonly take: (holder: string) => HandedGive | null;
  readonly settle: (give: HandedGive) => void;
}

export const useHandedGivesStore = create<HandedGivesState>((set, get) => ({
  gives: [],
  hand: (give) =>
    set((state) => ({
      gives: [
        ...state.gives.filter((entry) => entry.holder !== give.holder),
        give,
      ],
    })),
  take: (holder) => {
    const handed = get().gives.find((entry) => entry.holder === holder);
    if (handed === undefined) return null;
    set((state) => ({
      gives: state.gives.filter((entry) => entry !== handed),
    }));
    return handed;
  },
  settle: (give) =>
    set((state) => ({
      gives: state.gives.filter((entry) => entry !== give),
    })),
}));
