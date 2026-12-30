import { create } from "zustand";
import { persist } from "zustand/middleware";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";

/** How the Workers view draws a task's workers: as a block, or as one tree. */
export type WorkersShape = "3d" | "2d";

interface WorkersViewStore {
  readonly shape: WorkersShape;
  readonly setShape: (shape: WorkersShape) => void;
}

/** The shape this person last picked, for every task's Workers view on this device. */
export const useWorkersViewStore = create<WorkersViewStore>()(
  persist(
    (set) => ({
      shape: "3d",
      setShape: (shape) => set({ shape }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.workersView)),
      partialize: (state) => ({ shape: state.shape }),
    },
  ),
);
