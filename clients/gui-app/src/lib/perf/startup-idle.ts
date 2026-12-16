import { useState } from "react";
import { create } from "zustand";

const useStartupStore = create(() => ({ idle: false }));

/** One idle request per window, from the first committed ready editor. */
export function scheduleStartupSurfaces(): void {
  const warm = () => useStartupStore.setState({ idle: true });
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warm);
  } else {
    window.setTimeout(warm, 1000);
  }
}

/**
 * An early request mounts in the requesting render. Keep that instance even
 * after dismissal so exit animations, pending work and local state survive.
 * Windows without an editor can always take the same on-demand path.
 */
export function useStartupSurface(requested: boolean): boolean {
  const idle = useStartupStore((state) => state.idle);
  const [started, setStarted] = useState(requested);
  if (requested && !started && !idle) setStarted(true);
  return idle || started || requested;
}
