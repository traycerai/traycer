import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { accountPreferenceStorage } from "@/lib/persist/preference-storage";
import { basePersistOptions, settingsSkillsPickKey } from "@/lib/persist";
import {
  skillsPickSchema,
  type SkillsPick,
} from "@/lib/skill-store/skills-pick";

const storedPickSchema = z.object({ pick: skillsPickSchema.nullable() });

/**
 * What Settings ▸ Skills last showed skills for, for the signed-in account:
 * the page opens on it again. `null` until the person's first pick, when the
 * page opens on Personal.
 */
interface SkillsPickState {
  readonly pick: SkillsPick | null;
  readonly setPick: (pick: SkillsPick) => void;
}

export const useSkillsPickStore = create<SkillsPickState>()(
  persistRouted(
    (set) => ({
      pick: null,
      setPick: (pick) => set({ pick }),
    }),
    {
      // Anonymous bucket until the account preference edge retargets it to
      // the signed-in account (`account-preference-edge.ts`).
      ...basePersistOptions(settingsSkillsPickKey(null)),
      storage: createJSONStorage(() => accountPreferenceStorage),
      partialize: (state) => ({ pick: state.pick }),
      // Written by an earlier build, so read as outside data: a pick this
      // build cannot read opens the page on Personal.
      merge: (persisted, current) => {
        const stored = storedPickSchema.safeParse(persisted);
        return { ...current, pick: stored.success ? stored.data.pick : null };
      },
    },
  ),
);
