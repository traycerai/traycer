import { create } from "zustand";

export type MemoryPressureLevel = "normal" | "warning" | "critical";

/**
 * Raised on the app's page by the iOS shell at each change in memory pressure
 * (`CrashReporting.observeMemoryPressure`). iOS ends the page's process past
 * the memory it may use, which reloads the app and loses what the person was
 * doing; canvases step back as the level rises (`use-canvas-memory-steps.ts`).
 * Other shells never raise it.
 */
const MEMORY_PRESSURE_EVENT = "traycerMemoryPressure";

/**
 * The level now, for the whole app, so a canvas opened later follows it too.
 * `notice` counts every notice, so a canvas also acts on a repeat of the same
 * level: a fresh critical takes it back to one board.
 */
export const useMemoryPressureStore = create<{
  readonly level: MemoryPressureLevel;
  readonly notice: number;
}>(() => ({ level: "normal", notice: 0 }));

function levelOf(event: Event): MemoryPressureLevel | null {
  const level: unknown = Reflect.get(event, "level");
  return level === "normal" || level === "warning" || level === "critical"
    ? level
    : null;
}

/**
 * Follows the levels the shell raises from now on. Called by the iOS entry
 * before the app first renders. Returns how to give the level the shell
 * reported at start, which only applies if no notice has come since.
 */
export function followMemoryPressure(): (atStart: MemoryPressureLevel) => void {
  let noticed = false;
  window.addEventListener(MEMORY_PRESSURE_EVENT, (event) => {
    const level = levelOf(event);
    if (level === null) return;
    noticed = true;
    useMemoryPressureStore.setState((state) => ({
      level,
      notice: state.notice + 1,
    }));
  });
  return (atStart) => {
    if (!noticed) useMemoryPressureStore.setState({ level: atStart });
  };
}
