import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { EpicCanvasSidebarNodeDragData } from "@/components/epic-canvas/dnd/dnd";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { readSidebarIndexRow } from "./sidebar-index-reparent";

/**
 * What a drag of a task's sidebar row reads the task's artifacts through at
 * this moment: the index session the controller holds for the task now, or
 * `"projection"` where it holds none. `null` while the task is indexed but
 * served from another computer than the one the drag began on, so a drag
 * cannot reach that computer's artifacts through a sidebar registered after
 * it began. Each check reads it again; a drop never trusts its hover.
 */
export function sidebarDragSession(
  drag: Pick<EpicCanvasSidebarNodeDragData, "epicId" | "hostId">,
): ArtifactIndexSession | "projection" | null {
  const session = getEpicSessionController().readArtifactIndexSession(
    drag.epicId,
  );
  if (session === null) return "projection";
  const handle = getOpenEpicRegistry().peek(drag.epicId);
  return handle !== null && getEpicSessionHandleHostId(handle) === drag.hostId
    ? session
    : null;
}

/**
 * The artifact a drag of a sidebar artifact row stands for, read now: on a
 * task read through the index lane, the row the drag's own tab draws for the
 * task's current session (`readSidebarIndexRow`, no pin taken), or `null`
 * where that tab draws no such row for it; `"projection"` where the task has
 * no index session, which its callers read as before.
 */
export function readDraggedSidebarArtifact(
  drag: Pick<
    EpicCanvasSidebarNodeDragData,
    "epicId" | "hostId" | "viewTabId" | "nodeId"
  >,
): EpicIndexArtifact | "projection" | null {
  const session = sidebarDragSession(drag);
  if (session === null || session === "projection") return session;
  return (
    readSidebarIndexRow({
      session,
      tabId: drag.viewTabId,
      artifactId: drag.nodeId,
    })?.artifact ?? null
  );
}
