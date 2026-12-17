import { create } from "zustand";

/**
 * The skill a person just added by hand, so its row on the Skills page can
 * show where it landed. It clears once the row's tint has faded.
 */
interface JustAddedSkillState {
  readonly skillId: string | null;
  readonly mark: (skillId: string) => void;
}

/** The tint holds, then fades over the rest of this. */
const SHOWN_FOR_MS = 4200;

let clearing: number | undefined;

export const useJustAddedSkillStore = create<JustAddedSkillState>((set) => ({
  skillId: null,
  mark: (skillId) => {
    window.clearTimeout(clearing);
    set({ skillId });
    clearing = window.setTimeout(() => set({ skillId: null }), SHOWN_FOR_MS);
  },
}));
