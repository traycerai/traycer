import { act } from "@testing-library/react";
import { createStore } from "zustand";
import type { SurfaceHold } from "@/components/epic-canvas/surface-host/surface-hold";

/** What the task's session holds in the mounted tile. */
export const evictedTileHold = createStore<{ readonly hold: SurfaceHold }>(
  () => ({ hold: "none" }),
);

const paneVisibility = { visible: true, listeners: new Set<() => void>() };

/** Shows or hides the mounted tile the way a tab host keeps a tab behind another. */
export function setEvictedTilePaneVisible(visible: boolean): void {
  paneVisibility.visible = visible;
  act(() => {
    for (const listener of paneVisibility.listeners) listener();
  });
}

export function resetEvictedTilePaneVisible(): void {
  paneVisibility.visible = true;
  evictedTileHold.setState({ hold: "none" });
}

export function subscribeEvictedTilePaneVisible(
  listener: () => void,
): () => void {
  paneVisibility.listeners.add(listener);
  return () => {
    paneVisibility.listeners.delete(listener);
  };
}

export function evictedTilePaneVisible(): boolean {
  return paneVisibility.visible;
}
