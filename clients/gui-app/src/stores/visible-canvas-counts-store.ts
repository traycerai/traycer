import { create } from "zustand";
import type { CanvasBoardCounts } from "@traycer-clients/shared/platform/runner-host";

/**
 * The board counts of each canvas on screen, by artifact id. Only a canvas's
 * editor knows them, so it publishes them while it is visible
 * (`usePublishVisibleCanvasCounts`); the visible-screen report reads them for
 * the canvas the phone shows (`VisibleScreenPublisher`). A canvas that is
 * hidden, retained behind another tab or gone has no entry.
 */
interface VisibleCanvasCountsState {
  readonly byArtifactId: ReadonlyMap<string, CanvasBoardCounts>;
}

export const useVisibleCanvasCountsStore = create<VisibleCanvasCountsState>(
  () => ({ byArtifactId: new Map() }),
);
