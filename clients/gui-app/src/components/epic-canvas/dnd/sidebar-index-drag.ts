import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicCanvasSidebarNodeDragData } from "@/components/epic-canvas/dnd/dnd";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { identityOf } from "@/stores/epics/open-epic/lane-write-evidence";
import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  readSidebarIndexRow,
  type IndexedArtifactRow,
} from "./sidebar-index-reparent";

type SidebarNodeDrag = Pick<
  EpicCanvasSidebarNodeDragData,
  "epicId" | "viewTabId" | "nodeId"
>;

/**
 * What a drag of a sidebar artifact row was bound to when it began.
 * - `projection`: the drag's tab read the task's projection. Every check
 *   reads the projection as it did before the index lane.
 * - `index`: the tab drew the task's index session on that handle, with the
 *   dragged row of that identity. Every check needs the same handle and
 *   session and a row of the same identity, so a drag never reaches another
 *   session, computer or artifact that took the tab's place.
 * - `refused`: the tab drew neither, so no drop takes the drag.
 */
export type SidebarDragBinding =
  | { readonly kind: "projection" }
  | {
      readonly kind: "index";
      readonly handle: OpenEpicStoreHandle;
      readonly session: ArtifactIndexSession;
      readonly identity: LaneArtifactIdentity;
    }
  | { readonly kind: "refused" };

const PROJECTION: SidebarDragBinding = { kind: "projection" };
const REFUSED: SidebarDragBinding = { kind: "refused" };

/** By the payload a gesture keeps from its start to its end. */
const bindings = new WeakMap<SidebarNodeDrag, SidebarDragBinding>();

/**
 * The handle and index session the drag's own tab reads now, as one pair,
 * while the registry serves that same handle; `"projection"` where the tab
 * reads no index session, and `null` while the registry already serves
 * another handle.
 */
function tabIndexNow(drag: SidebarNodeDrag):
  | {
      readonly handle: OpenEpicStoreHandle;
      readonly session: ArtifactIndexSession;
    }
  | "projection"
  | null {
  const tab = getEpicSessionController().readTabSnapshot(
    drag.epicId,
    drag.viewTabId,
  );
  if (tab.artifactIndexSession === null) return "projection";
  return tab.handle !== null &&
    getOpenEpicRegistry().peek(drag.epicId) === tab.handle
    ? { handle: tab.handle, session: tab.artifactIndexSession }
    : null;
}

function bindingNow(drag: SidebarNodeDrag): SidebarDragBinding {
  const tab = tabIndexNow(drag);
  if (tab === "projection") return PROJECTION;
  if (tab === null) return REFUSED;
  const row = readSidebarIndexRow({
    session: tab.session,
    tabId: drag.viewTabId,
    artifactId: drag.nodeId,
  });
  return row === null
    ? REFUSED
    : {
        kind: "index",
        handle: tab.handle,
        session: tab.session,
        identity: identityOf(row.artifact),
      };
}

/**
 * Binds a drag of a sidebar artifact row, at its start, to what its tab
 * reads then. The gesture keeps `drag`, its payload, to its end
 * (`keepSidebarNodeDragSource`), so every later check reads this binding and
 * never a payload the row re-stamps mid-gesture.
 */
export function bindSidebarDrag(drag: SidebarNodeDrag): void {
  bindings.set(drag, bindingNow(drag));
}

/**
 * The binding of the gesture `drag` began. A payload no gesture bound, read
 * outside a drag, binds as a gesture starting now would.
 */
export function sidebarDragBinding(drag: SidebarNodeDrag): SidebarDragBinding {
  return bindings.get(drag) ?? bindingNow(drag);
}

/**
 * The dragged row for an `index` binding, read now: the row the drag's own
 * tab draws for the bound session, while that tab still reads the bound
 * handle and session, the registry still serves that handle, and the row is
 * still the artifact the drag began on (its kind and creation time). It
 * takes no pin. `null` otherwise.
 */
export function boundSidebarRow(
  binding: Extract<SidebarDragBinding, { readonly kind: "index" }>,
  drag: SidebarNodeDrag,
): IndexedArtifactRow | null {
  const tab = tabIndexNow(drag);
  if (
    tab === null ||
    tab === "projection" ||
    tab.handle !== binding.handle ||
    tab.session !== binding.session
  ) {
    return null;
  }
  const row = readSidebarIndexRow({
    session: binding.session,
    tabId: drag.viewTabId,
    artifactId: drag.nodeId,
  });
  return row !== null &&
    sameLaneIdentity(identityOf(row.artifact), binding.identity)
    ? row
    : null;
}

/**
 * The artifact a drag of a sidebar artifact row stands for, read now: for a
 * drag bound to the index, its bound row (`boundSidebarRow`), or `null`;
 * `"projection"` for a drag bound to the projection, which its callers read
 * as before; `null` for a refused drag.
 */
export function readDraggedSidebarArtifact(
  drag: SidebarNodeDrag,
): EpicIndexArtifact | "projection" | null {
  const binding = sidebarDragBinding(drag);
  if (binding.kind === "projection") return "projection";
  if (binding.kind === "refused") return null;
  return boundSidebarRow(binding, drag)?.artifact ?? null;
}
