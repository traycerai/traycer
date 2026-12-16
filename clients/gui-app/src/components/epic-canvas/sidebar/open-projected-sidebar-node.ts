/**
 * Open a freshly created sidebar node as a canvas tile once its projection
 * lands in the open-epic store. Shared by the sidebar root-create flow
 * (`epic-sidebar.tsx`) and the artifact-tree child-create flow
 * (`epic-sidebar-artifact-tree.tsx`) so the wait/subscribe/timeout dance and
 * the `onBeforeOpen` handoff (e.g. one-shot editor focus) stay in lockstep.
 */
import { v4 as uuidv4 } from "uuid";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
  type EpicNodeRef,
  type OpenableEpicNodeKind,
} from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { liveIndexArtifact } from "@/stores/epics/artifact-index/pinned-artifact";

const PROJECTED_NODE_OPEN_WAIT_MS = 30_000;

export interface ProjectedSidebarNodeOpenArgs {
  readonly epicHandle: OpenEpicStoreHandle;
  readonly nodeId: string;
  readonly fallbackHostId: string;
  /** Opens the resolved node - the caller builds the whole `openTile` intent
   * (gesture, placement, target tab) and closes over it. */
  readonly openNode: (node: EpicNodeRef) => void;
  /** Runs with the resolved node ref right before the tile opens. */
  readonly onBeforeOpen: ((node: EpicNodeRef) => void) | null;
  readonly onOpened: () => void;
  readonly onUnavailable: () => void;
  /** Notified when the wait settles so callers can drop their cancel handle. */
  readonly onCleanup: ((cleanup: () => void) => void) | null;
}

/**
 * Returns a cancel function. If the node is already projected, it opens
 * synchronously and the returned cancel is a no-op; otherwise the store (and,
 * where the task is read through the index lane, the node's pin) is watched
 * until the node appears or the wait times out.
 *
 * Caller-cancel vs timeout are distinct give-ups: the returned cancel is
 * SILENT (tears the wait down, notifies `onCleanup`, but never fires
 * `onUnavailable`) because "I no longer care / a newer action superseded this"
 * is not "the node is unavailable". Only the 30s timeout — the genuine
 * give-up that warrants a fallback — fires `onUnavailable`.
 */
export function openProjectedSidebarNodeInTabWhenAvailable(
  args: ProjectedSidebarNodeOpenArgs,
): () => void {
  let cancelled = false;
  let opened = false;
  let timeoutId: number | null = null;
  let unsubscribe: (() => void) | null = null;
  const teardown = (notifyUnavailable: boolean) => {
    if (cancelled) return;
    cancelled = true;
    unsubscribe?.();
    releasePin?.();
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (notifyUnavailable && !opened) args.onUnavailable();
    if (args.onCleanup !== null) {
      args.onCleanup(cancel);
    }
  };
  // Returned to the caller: a silent cancel (no `onUnavailable`).
  const cancel = () => teardown(false);
  // A session that replaces the caller's in place can be the one the node's
  // record reaches, so the wait reads whichever is mounted for the epic.
  const registry = getOpenEpicRegistry();
  const epicId = args.epicHandle.epicId;
  // Where the task is read through the index lane, an artifact arrives as its
  // pin's live answer. A node just created can be answered `unknownId` until
  // its create lands, so only `live` opens it; anything else keeps waiting.
  const indexSession =
    getEpicSessionController().readArtifactIndexSession(epicId);
  const releasePin =
    indexSession === null ? null : indexSession.acquirePin(args.nodeId, "row");
  const openIfProjected = () => {
    const node = resolveProjectedSidebarNode(
      (registry.peek(epicId) ?? args.epicHandle).store.getState(),
      indexSession,
      args.nodeId,
      args.fallbackHostId,
    );
    if (node === null) return false;
    const nodeRef = makeOpenableNodeRef({ ...node, instanceId: uuidv4() });
    if (args.onBeforeOpen !== null) {
      args.onBeforeOpen(nodeRef);
    }
    args.openNode(nodeRef);
    opened = true;
    args.onOpened();
    return true;
  };
  if (openIfProjected()) {
    cancelled = true;
    releasePin?.();
    return () => undefined;
  }

  const wake = () => {
    if (cancelled) return;
    if (!openIfProjected()) return;
    // Opened: tear down without firing `onUnavailable` (the node was found).
    teardown(false);
  };
  const unsubscribeCaller = args.epicHandle.store.subscribe(wake);
  const unsubscribeMounted = subscribeToRegisteredEpics(
    registry,
    [epicId],
    wake,
  );
  const unsubscribePin = indexSession?.store.subscribe(wake) ?? null;
  unsubscribe = () => {
    unsubscribeCaller();
    unsubscribeMounted();
    unsubscribePin?.();
  };
  // The genuine give-up: fire `onUnavailable` so the caller can fall back.
  timeoutId = window.setTimeout(
    () => teardown(true),
    PROJECTED_NODE_OPEN_WAIT_MS,
  );
  return cancel;
}

function resolveProjectedSidebarNode(
  state: OpenEpicState,
  indexSession: ArtifactIndexSession | null,
  nodeId: string,
  fallbackHostId: string,
): {
  readonly id: string;
  readonly type: OpenableEpicNodeKind;
  readonly name: string;
  readonly hostId: string;
} | null {
  if (Object.hasOwn(state.chats.byId, nodeId)) {
    const chat = state.chats.byId[nodeId];
    return {
      id: chat.id,
      type: "chat",
      // An untitled chat is named by its kind: "New bot", "New thread",
      // "Untitled agent".
      name: displayTitle(chat.title, chatTitleKindIn(state, nodeId)),
      hostId: chat.hostId ?? fallbackHostId,
    };
  }
  let artifact: Pick<EpicIndexArtifact, "id" | "kind" | "title"> | null;
  if (indexSession === null) {
    artifact = Object.hasOwn(state.artifacts.byId, nodeId)
      ? state.artifacts.byId[nodeId]
      : null;
  } else {
    artifact = liveIndexArtifact(readArtifactPin(indexSession, nodeId, "row"));
  }
  if (artifact === null || !isOpenableEpicNodeKind(artifact.kind)) return null;
  return {
    id: artifact.id,
    type: artifact.kind,
    name: displayTitle(artifact.title, artifact.kind),
    hostId: fallbackHostId,
  };
}
