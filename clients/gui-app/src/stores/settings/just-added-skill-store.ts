import { create } from "zustand";

/**
 * The skills a person just added, from a file or a repository, so their rows
 * on the Skills page can show where they landed. Clears once the rows' tint has faded.
 */
interface JustAddedSkillState {
  readonly skillIds: ReadonlySet<string>;
  readonly mark: (skillIds: readonly string[]) => void;
}

/** The tint holds, then fades over the rest of this. */
const SHOWN_FOR_MS = 4200;

let clearing: number | undefined;
const EMPTY: ReadonlySet<string> = new Set();

export const useJustAddedSkillStore = create<JustAddedSkillState>((set) => ({
  skillIds: EMPTY,
  mark: (skillIds) => {
    window.clearTimeout(clearing);
    set({ skillIds: new Set(skillIds) });
    clearing = window.setTimeout(() => set({ skillIds: EMPTY }), SHOWN_FOR_MS);
  },
}));
