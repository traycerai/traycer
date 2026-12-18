import { create } from "zustand";

/**
 * The skill(s) a person just added or imported, so their rows on the Skills
 * page can show where they landed. Clears once the rows' tint has faded.
 */
interface JustAddedSkillState {
  readonly skillIds: ReadonlySet<string>;
  readonly mark: (skillId: string) => void;
  readonly markMany: (skillIds: readonly string[]) => void;
}

/** The tint holds, then fades over the rest of this. */
const SHOWN_FOR_MS = 4200;

let clearing: number | undefined;
const EMPTY: ReadonlySet<string> = new Set();

export const useJustAddedSkillStore = create<JustAddedSkillState>((set) => ({
  skillIds: EMPTY,
  mark: (skillId) => {
    window.clearTimeout(clearing);
    set({ skillIds: new Set([skillId]) });
    clearing = window.setTimeout(
      () => set({ skillIds: EMPTY }),
      SHOWN_FOR_MS,
    );
  },
  markMany: (skillIds) => {
    window.clearTimeout(clearing);
    if (skillIds.length === 0) {
      set({ skillIds: EMPTY });
      return;
    }
    set({ skillIds: new Set(skillIds) });
    clearing = window.setTimeout(
      () => set({ skillIds: EMPTY }),
      SHOWN_FOR_MS,
    );
  },
}));
