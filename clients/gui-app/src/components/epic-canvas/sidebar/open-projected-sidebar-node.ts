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
import { artifactPublicationCovers } from "@/stores/epics/artifact-index/artifact-page-cache";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

const PROJECTED_NODE_OPEN_WAIT_MS = 30_000;

export interface CreatedArtifactPublication {
  readonly authorityEpoch: string;
  readonly committedSeq: number;
}

export function holdCreatedArtifact(
  handle: OpenEpicStoreHandle,
  authorityEpoch: string | null,
  committedSeq: number | null,
  create: {
    readonly artifactId: string;
    readonly parentId: string | null;
    readonly title: string;
  },
): CreatedArtifactPublication | null {
  const mode = handle.store.getState().artifactRecordDisplayMode;
  if (
    handle.hostId !== POOL_HOST_ID ||
    mode?.pair !== "state2Read1" ||
    mode.authorityEpoch !== authorityEpoch ||
    committedSeq === null
  )
    return null;
  handle.store
    .getState()
    .noteArtifactWriteReceipt(
      create.artifactId,
      { kind: "create-artifact", ...create },
      mode.authorityEpoch,
      committedSeq,
    );
  return { authorityEpoch: mode.authorityEpoch, committedSeq };
}

export class ProjectedOpenCancelRegistry {
  private readonly cancels = new Set<() => void>();

  get pending(): boolean {
    return this.cancels.size > 0;
  }

  add(cancel: () => void): void {
    this.cancels.add(cancel);
  }

  delete(cancel: () => void): void {
    this.cancels.delete(cancel);
  }

  /** Whether any wait was still running. */
  cancelAll(): boolean {
    const pending = this.cancels.size > 0;
    for (const cancel of this.cancels) {
      cancel();
    }
    this.cancels.clear();
    return pending;
  }
}

export interface ProjectedSidebarNodeOpenArgs {
  readonly epicHandle: OpenEpicStoreHandle;
  readonly nodeId: string;
  /** A durable create can wait through a frozen publication during a rebuild. */
  readonly publication?: CreatedArtifactPublication;
  readonly fallbackHostId: string;
  /** Opens the resolved node - the caller builds the whole `openTile` intent
   * (gesture, placement, target tab) and closes over it. */
  readonly openNode: (node: EpicNodeRef) => void;
  /** Runs with the resolved node ref right before the tile opens. */
  readonly onBeforeOpen: ((node: EpicNodeRef) => void) | null;
  readonly onOpened: () => void;
  readonly onUnavailable: () => void;
  /** When specified, a wait that expires is reported separately from removal. */
  readonly onTimeout?: () => void;
  /** Registers a cancel handle only when opening had to wait. */
  readonly onWaiting?: (cancel: () => void) => void;
  /** Notified when the wait settles so callers can drop their cancel handle. */
  readonly onCleanup: ((cleanup: () => void) => void) | null;
}

/**
 * Returns a cancel function. If the node is already projected, it opens
 * synchronously and the returned cancel is a no-op; otherwise the store (and,
 * where the task is read through the index lane, the node's pin) is watched
 * until the node appears. A durable cloud create waits for its publication
 * within the same authority. Other opens keep the existing timeout.
 *
 * Caller-cancel vs timeout are distinct give-ups: the returned cancel is
 * SILENT (tears the wait down, notifies `onCleanup`, but never fires
 * an outcome callback). A deletion answers `onUnavailable`. A timeout
 * calls `onTimeout` when provided, or falls back to `onUnavailable`.
 */
export function openProjectedSidebarNodeInTabWhenAvailable(
  args: ProjectedSidebarNodeOpenArgs,
): () => void {
  let cancelled = false;
  let opened = false;
  let timeoutId: number | null = null;
  let unsubscribe: (() => void) | null = null;
  // A session that replaces the caller's in place can be the one the node's
  // record reaches, so the wait reads whichever is mounted for the epic.
  const registry = getOpenEpicRegistry();
  const controller = getEpicSessionController();
  const epicId = args.epicHandle.epicId;
  // Where the task is read through the index lane, an artifact arrives as its
  // pin's live answer, on whichever index session the task has now. A node
  // just created can be answered `unknownId` until its create lands, so that
  // answer keeps waiting.
  let indexSession: ArtifactIndexSession | null = null;
  let releasePin: (() => void) | null = null;
  let unsubscribePin: (() => void) | null = null;
  const unbindSession = () => {
    unsubscribePin?.();
    unsubscribePin = null;
    releasePin?.();
    releasePin = null;
  };
  const watchPin = () => {
    unsubscribePin = indexSession?.store.subscribe(wake) ?? null;
  };
  const bindSession = (next: ArtifactIndexSession | null) => {
    unbindSession();
    indexSession = next;
    releasePin = next?.acquirePin(args.nodeId, "row") ?? null;
  };
  const teardown = (onNotOpened: (() => void) | null) => {
    if (cancelled) return;
    cancelled = true;
    unsubscribe?.();
    unbindSession();
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (!opened) onNotOpened?.();
    if (args.onCleanup !== null) {
      args.onCleanup(cancel);
    }
  };
  // Returned to the caller: a silent cancel (no `onUnavailable`).
  const cancel = () => teardown(null);
  const resolve = (): ProjectedSidebarNodeResolution => {
    const handle = registry.peek(epicId) ?? args.epicHandle;
    const state = handle.store.getState();
    const publication = args.publication;
    if (publication !== undefined)
      return resolvePublishedCreate(
        handle,
        publication,
        args.nodeId,
        args.fallbackHostId,
      );
    return resolveProjectedSidebarNode(
      state,
      indexSession,
      args.nodeId,
      args.fallbackHostId,
    );
  };
  const open = (node: ProjectedSidebarNode) => {
    const nodeRef = makeOpenableNodeRef({ ...node, instanceId: uuidv4() });
    if (args.onBeforeOpen !== null) {
      args.onBeforeOpen(nodeRef);
    }
    args.openNode(nodeRef);
    opened = true;
    args.onOpened();
  };
  const wake = () => {
    if (cancelled) return;
    const resolved = resolve();
    if (resolved.kind === "wait") return;
    if (resolved.kind === "open") open(resolved.node);
    // Opened, or gone: `onUnavailable` fires only for a node not opened.
    teardown(args.onUnavailable);
  };
  bindSession(controller.readArtifactIndexSession(epicId));
  // Settled at once: nothing was waited on, so the caller is told nothing
  // beyond the outcome and holds no cancel to drop.
  const first = resolve();
  if (first.kind !== "wait") {
    cancelled = true;
    unbindSession();
    if (first.kind === "open") open(first.node);
    else args.onUnavailable();
    return () => undefined;
  }

  watchPin();
  const unsubscribeCaller = args.epicHandle.store.subscribe(wake);
  const unsubscribePages =
    args.publication === undefined
      ? undefined
      : args.epicHandle.artifactPages?.store.subscribe(wake);
  const unsubscribeMounted = subscribeToRegisteredEpics(
    registry,
    [epicId],
    wake,
  );
  const unsubscribeController = controller.subscribe(() => {
    if (cancelled) return;
    const next = controller.readArtifactIndexSession(epicId);
    if (next !== indexSession) {
      bindSession(next);
      watchPin();
    }
    wake();
  });
  unsubscribe = () => {
    unsubscribeCaller();
    unsubscribePages?.();
    unsubscribeMounted();
    unsubscribeController();
  };
  // The genuine give-up: fire `onUnavailable` so the caller can fall back.
  if (args.publication === undefined)
    timeoutId = window.setTimeout(
      () => teardown(args.onTimeout ?? args.onUnavailable),
      PROJECTED_NODE_OPEN_WAIT_MS,
    );
  args.onWaiting?.(cancel);
  return cancel;
}

interface ProjectedSidebarNode {
  readonly id: string;
  readonly type: OpenableEpicNodeKind;
  readonly name: string;
  readonly hostId: string;
}

type ProjectedSidebarNodeResolution =
  | { readonly kind: "open"; readonly node: ProjectedSidebarNode }
  | { readonly kind: "wait" }
  | { readonly kind: "gone" };

function resolvePublishedCreate(
  handle: OpenEpicStoreHandle,
  publication: CreatedArtifactPublication,
  nodeId: string,
  hostId: string,
): ProjectedSidebarNodeResolution {
  const state = handle.store.getState();
  const mode = state.artifactRecordDisplayMode;
  if (
    state.writeSessionEnded ||
    mode?.pair !== "state2Read1" ||
    mode.authorityEpoch !== publication.authorityEpoch
  )
    return { kind: "gone" };
  const pages = handle.artifactPages?.store.getState();
  const scope = pages?.scope;
  if (scope?.authorityEpoch !== publication.authorityEpoch || !scope.current())
    return { kind: "wait" };
  const answer = pages?.cache.ids.get(nodeId);
  if (
    answer?.kind !== "answer" ||
    !artifactPublicationCovers(
      answer.revision.published,
      publication.committedSeq,
    )
  )
    return { kind: "wait" };
  return answer.answer.result === "live"
    ? openableArtifact(answer.answer.row.artifact, hostId)
    : { kind: "gone" };
}

function resolveProjectedSidebarNode(
  state: OpenEpicState,
  indexSession: ArtifactIndexSession | null,
  nodeId: string,
  fallbackHostId: string,
): ProjectedSidebarNodeResolution {
  if (Object.hasOwn(state.chats.byId, nodeId)) {
    const chat = state.chats.byId[nodeId];
    return {
      kind: "open",
      node: {
        id: chat.id,
        type: "chat",
        // An untitled chat is named by its kind: "New bot", "New thread",
        // "Untitled agent".
        name: displayTitle(chat.title, chatTitleKindIn(state, nodeId)),
        hostId: chat.hostId ?? fallbackHostId,
      },
    };
  }
  let artifact: Pick<EpicIndexArtifact, "id" | "kind" | "title"> | null;
  if (indexSession === null) {
    artifact = Object.hasOwn(state.artifacts.byId, nodeId)
      ? state.artifacts.byId[nodeId]
      : null;
  } else {
    const view = readArtifactPin(indexSession, nodeId, "row");
    if (view.state === "deleted") {
      if (indexSession.pinAnswerConfirmed(nodeId)) return { kind: "gone" };
      // Deleted as of an earlier confirmation: the tile waits for this one's
      // answer, under the name the artifact had.
      artifact = view.marker;
    } else {
      artifact = liveIndexArtifact(view);
    }
  }
  return openableArtifact(artifact, fallbackHostId);
}

function openableArtifact(
  artifact: Pick<EpicIndexArtifact, "id" | "kind" | "title"> | null,
  hostId: string,
): ProjectedSidebarNodeResolution {
  if (artifact === null || !isOpenableEpicNodeKind(artifact.kind)) {
    return { kind: "wait" };
  }
  return {
    kind: "open",
    node: {
      id: artifact.id,
      type: artifact.kind,
      name: displayTitle(artifact.title, artifact.kind),
      hostId,
    },
  };
}
