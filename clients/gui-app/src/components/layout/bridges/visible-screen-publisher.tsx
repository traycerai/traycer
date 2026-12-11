import { useEffect } from "react";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  resolveVisibleScreenKind,
  type StandaloneScreenKind,
} from "@/lib/visible-screen";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import { useEpicCanvas } from "@/stores/epics/canvas/canvas-selectors";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { useVisibleCanvasCountsStore } from "@/stores/visible-canvas-counts-store";

/**
 * Tells the runner host which screen is in front of the person, each time it
 * changes (`IRunnerHost.reportVisibleScreen`), so the phone's crash reports
 * say what was open (`resolveVisibleScreenKind`): inside a task, the tile in
 * use (`useEngagedMobileTileStore`; of two side by side, the one last touched),
 * with a canvas's board counts. Read from the tab layout and not the route,
 * which still sits on the landing route after a phone cold restore.
 */
export function VisibleScreenPublisher(props: {
  readonly standalone: StandaloneScreenKind | null;
}): null {
  const runnerHost = useRunnerHost();
  const notificationsOpen = useNotificationsPopoverStore((state) => state.open);
  const focused = useTabsStore(selectHostFocusedRef);
  const tile = useTileInUse(focused?.kind === "epic" ? focused.id : undefined);
  const kind = resolveVisibleScreenKind({
    standalone: props.standalone,
    notificationsOpen,
    focused,
    tile: tile?.type ?? null,
  });
  const canvasId =
    kind === "canvas" && tile !== null && tile.type === "canvas"
      ? tile.id
      : null;
  const counts = useVisibleCanvasCountsStore((state) =>
    canvasId === null ? undefined : state.byArtifactId.get(canvasId),
  );
  const boards = counts?.boards ?? null;
  const liveBoards = counts?.liveBoards ?? null;
  const inCanvasPage = counts?.inCanvasPage ?? null;

  useEffect(() => {
    if (kind === "canvas") {
      runnerHost.reportVisibleScreen({
        kind,
        counts:
          boards === null || liveBoards === null || inCanvasPage === null
            ? null
            : { boards, liveBoards, inCanvasPage },
      });
    } else {
      runnerHost.reportVisibleScreen({ kind });
    }
  }, [runnerHost, kind, boards, liveBoards, inCanvasPage]);
  return null;
}

/**
 * Inside a task tab, the tile in use: the one its tile view published, or,
 * before the view has, the task's first tile.
 */
function useTileInUse(epicTabId: string | undefined): EpicCanvasTileRef | null {
  const canvas = useEpicCanvas(epicTabId);
  const engaged = useEngagedMobileTileStore((state) =>
    epicTabId === undefined ? undefined : state.byTabId.get(epicTabId),
  );
  if (epicTabId === undefined) return null;
  return engaged ?? selectMobileTile(canvas)?.ref ?? null;
}
