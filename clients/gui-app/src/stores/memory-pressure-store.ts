import { create } from "zustand";

export type MemoryPressureLevel = "normal" | "warning" | "critical";

/**
 * The phone's memory pressure now, for the whole app, as the iOS shell raises
 * it (`MemoryPressureListener`): a canvas opened later follows it too. iOS
 * ends the page's process past the memory it may use, which reloads the app
 * and loses what the person was doing; canvases step back as the level rises
 * (`use-canvas-memory-steps.ts`). Other shells never raise it.
 */
export const useMemoryPressureStore = create<{
  readonly level: MemoryPressureLevel;
}>(() => ({ level: "normal" }));
