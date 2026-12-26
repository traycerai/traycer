import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { TASK_STATE_SELECTION_SUPPORTED } from "@traycer-clients/shared/host-transport/served-stream-majors";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { identityOf } from "@/stores/epics/open-epic/lane-write-evidence";
import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { ArtifactRecordMode } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  readSidebarIndexRow,
  subscribeSidebarIndexSources,
  type IndexedArtifactRow,
} from "./sidebar-index-reparent";

type SidebarNodeDrag = Pick<
  EpicCanvasSidebarNodeDragData,
  "epicId" | "viewTabId" | "nodeId"
>;

/** The authority whose whole list a handle draws, and that replica of it. */
type WholeList = Pick<
  ArtifactRecordMode,
  "authorityEpoch" | "replicaGeneration"
>;

/**
 * What a drag of a sidebar artifact row was bound to when it began.
 * - `projection`: the drag's tab drew the task's whole list from its
 *   projection on that handle, as one authority served it. Every check needs
 *   the same handle and that authority's list still drawn. A hold of the
 *   task's records, and its return under that authority, leave the drag
 *   standing; another authority's list never takes it, though the same
 *   handle draws both.
 * - `index`: the tab drew the task's index session on that handle, with the
 *   dragged row of that identity. Every check needs the same handle and
 *   session and a row of the same identity, so a drag never reaches another
 *   session, computer or artifact that took the tab's place.
 * - `refused`: the tab drew neither, so no drop takes the drag.
 */
export type SidebarDragBinding =
  | {
      readonly kind: "projection";
      readonly source?: {
        readonly handle: OpenEpicStoreHandle;
        readonly list: WholeList;
      };
    }
  | {
      readonly kind: "index";
      readonly handle: OpenEpicStoreHandle;
      readonly session: ArtifactIndexSession;
      readonly identity: LaneArtifactIdentity;
    }
  | { readonly kind: "refused" };

/**
 * The whole list `state` draws now, or `null`. A task that has left its
 * authority may still draw that authority's rows, while it loads the next
 * one's in place or waits for the handle that replaces it, and those take no
 * drop.
 */
function drawnWholeList(state: OpenEpicState): WholeList | null {
  return state.snapshotLoaded &&
    state.poolTaskStatus !== "replace" &&
    projectionDisplaysArtifactRecords(state)
    ? (state.artifactRecordMode ?? state.artifactRecordDisplayMode)
    : null;
}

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
  if (tab === "projection") {
    if (!TASK_STATE_SELECTION_SUPPORTED) return PROJECTION;
    const handle = getEpicSessionController().readTabSnapshot(
      drag.epicId,
      drag.viewTabId,
    ).handle;
    if (handle === null || getOpenEpicRegistry().peek(drag.epicId) !== handle)
      return REFUSED;
    const list = drawnWholeList(handle.store.getState());
    return list === null
      ? REFUSED
      : { kind: "projection", source: { handle, list } };
  }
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
 * Whether what the session already holds for the artifact names `identity`
 * and nothing else: the answer of its row pin, held by any reader, and every
 * row a current range lists for it, at least one of which must exist. These
 * are what the write queue's lane admission takes the artifact's identity
 * from (`artifact-record-port.ts`: the live pin's row, else the first listed
 * row), so admission cannot take another artifact under the id, nor none. A
 * pin answering `deleted` or `unknownId` disagrees, and one with no answer
 * adds nothing. It takes no pin.
 */
function heldAnswersName(
  session: ArtifactIndexSession,
  artifactId: string,
  identity: LaneArtifactIdentity,
): boolean {
  const view = readArtifactPin(session, artifactId, "row");
  if (view.state === "deleted" || view.state === "unknownId") return false;
  const named = (artifact: EpicIndexArtifact): boolean =>
    sameLaneIdentity(identityOf(artifact), identity);
  if (view.state === "live" && !named(view.row.artifact)) return false;
  const listed = listedArtifactsOf(session.store.getState(), artifactId);
  return listed.every(named) && (view.state === "live" || listed.length > 0);
}

/**
 * The dragged row for an `index` binding, read now: the row the drag's own
 * tab draws for the bound session, while that tab still reads the bound
 * handle and session, the registry still serves that handle, and the row is
 * still the artifact the drag began on (its kind and creation time), as
 * everything the session holds for its id agrees (`heldAnswersName`). It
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
    sameLaneIdentity(identityOf(row.artifact), binding.identity) &&
    heldAnswersName(binding.session, drag.nodeId, binding.identity)
    ? row
    : null;
}

/**
 * Whether the drag still holds now: one bound to the index while its bound
 * row does (`boundSidebarRow`), one bound to the projection while its tab
 * still draws that handle's whole list, and a refused one never.
 */
export function sidebarDragHolds(drag: SidebarNodeDrag): boolean {
  const binding = sidebarDragBinding(drag);
  if (binding.kind === "index") return boundSidebarRow(binding, drag) !== null;
  return (
    binding.kind === "projection" &&
    sidebarProjectionBindingHolds(binding, drag)
  );
}

export function sidebarProjectionBindingHolds(
  binding: Extract<SidebarDragBinding, { readonly kind: "projection" }>,
  drag: SidebarNodeDrag,
): boolean {
  if (!TASK_STATE_SELECTION_SUPPORTED) return true;
  const { source } = binding;
  if (
    source === undefined ||
    getOpenEpicRegistry().peek(drag.epicId) !== source.handle
  )
    return false;
  const tab = getEpicSessionController().readTabSnapshot(
    drag.epicId,
    drag.viewTabId,
  );
  const list = drawnWholeList(source.handle.store.getState());
  return (
    tab.handle === source.handle &&
    tab.artifactIndexSession === null &&
    list?.authorityEpoch === source.list.authorityEpoch &&
    list.replicaGeneration === source.list.replicaGeneration
  );
}

/**
 * Calls `onChange` with whether the drag holds, each time that answer
 * changes: watched on its bound session's index store or its bound handle's
 * store, the session controller, the registry and the sidebars'
 * registrations, so a hover effect it no longer earns is withdrawn with no
 * pointer movement. A drag bound to the projection is refused from the first
 * time it stops holding: the task may draw a new authority's list before it
 * names that authority. A refused drag never changes. Returns the stop.
 */
export function watchSidebarDrag(
  drag: SidebarNodeDrag,
  onChange: (holds: boolean) => void,
): () => void {
  const binding = sidebarDragBinding(drag);
  let store:
    | ArtifactIndexSession["store"]
    | OpenEpicStoreHandle["store"]
    | undefined;
  if (binding.kind === "index") store = binding.session.store;
  else if (binding.kind === "projection") store = binding.source?.handle.store;
  if (store === undefined) return () => undefined;
  let holds = sidebarDragHolds(drag);
  const check = (): void => {
    const next = sidebarDragHolds(drag);
    if (next === holds) return;
    if (!next && binding.kind === "projection") bindings.set(drag, REFUSED);
    holds = next;
    onChange(next);
  };
  const stops = [
    store.subscribe(check),
    getEpicSessionController().subscribe(check),
    getOpenEpicRegistry().subscribe(check),
    subscribeSidebarIndexSources(check),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * Keeps the bound source's row pin held across `admit`, where the drop holds
 * on a live pin answer. The write queue's admission reads that answer after
 * the field reservation it makes first has published to listeners; a
 * listener releasing the last other hold there would drop the answer this
 * drop was judged on. A drop judged on listed rows needs no pin: the levels
 * change only on frames from the lane.
 */
export function withBoundSourcePin<Result>(
  binding: Extract<SidebarDragBinding, { readonly kind: "index" }>,
  artifactId: string,
  admit: () => Result,
): Result {
  const live =
    readArtifactPin(binding.session, artifactId, "row").state === "live";
  const release = live
    ? binding.session.acquirePin(artifactId, "row")
    : () => undefined;
  try {
    return admit();
  } finally {
    release();
  }
}

/**
 * A sidebar artifact row's drag that no longer holds (`sidebarDragHolds`):
 * it offers no hover effect anywhere, as no release takes it.
 */
export function isStaleSidebarArtifactDrag(
  source: EpicCanvasDragSourceData,
): boolean {
  return (
    source.kind === SIDEBAR_NODE_DND_TYPE &&
    !source.chatRow &&
    !sidebarDragHolds(source)
  );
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
