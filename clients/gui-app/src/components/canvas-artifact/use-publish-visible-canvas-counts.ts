import { useEffect } from "react";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useCanvasPageOpenStore } from "@/stores/canvas-page-open-store";
import { useVisibleCanvasCountsStore } from "@/stores/visible-canvas-counts-store";

/**
 * Publishes this canvas's board counts while it is on screen, with whether it
 * is drawn in the canvas page, for the phone's crash reports
 * (`useVisibleCanvasCountsStore`), and takes them back when it is hidden or
 * unmounts.
 */
export function usePublishVisibleCanvasCounts(
  artifactId: string,
  boards: number,
  liveBoards: number,
): void {
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const visible = paneVisible && tabSelected;
  const inCanvasPage = useCanvasPageOpenStore((state) => state.open);
  useEffect(() => {
    if (!visible) return;
    useVisibleCanvasCountsStore.setState((state) => ({
      byArtifactId: new Map(state.byArtifactId).set(artifactId, {
        boards,
        liveBoards,
        inCanvasPage,
      }),
    }));
    return () => {
      useVisibleCanvasCountsStore.setState((state) => {
        const byArtifactId = new Map(state.byArtifactId);
        byArtifactId.delete(artifactId);
        return { byArtifactId };
      });
    };
  }, [artifactId, visible, boards, liveBoards, inCanvasPage]);
}
