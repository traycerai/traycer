import { use, useCallback, useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { isEditableRole } from "@/lib/epic-permissions";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

type ActionMode = "write" | "comment" | "navigate";

function displayIsSuspended(
  handle: OpenEpicStoreHandle,
  state: OpenEpicState,
  artifactId: string,
): boolean {
  const target = handle.getBodyTarget?.(artifactId) ?? null;
  return (
    target === null ||
    target.attachment !==
      state.artifactRooms.attachmentByArtifactId?.[artifactId] ||
    target.docGuid !== state.artifactRooms.docGuidByArtifactId?.[artifactId] ||
    state.isArtifactBodyReconnecting(artifactId)
  );
}

/** Whether the server that holds the task can take a write to this body now. */
export function serverBodyStatus(
  handle: OpenEpicStoreHandle,
  state: OpenEpicState,
  artifactId: string,
  artifactKind: string,
): "ready" | "held" | "unavailable" {
  if (state.poolTaskStatus === "replace") return "held";
  const rooms = state.artifactRooms;
  if (state.installedArm === "lanes") {
    if (displayIsSuspended(handle, state, artifactId))
      return state.getArtifactFragment(artifactId) === null
        ? "unavailable"
        : "held";
  }
  return !Object.hasOwn(state.deletedArtifacts.byId, artifactId) &&
    Object.hasOwn(state.artifacts.byId, artifactId) &&
    state.artifacts.byId[artifactId].kind === artifactKind &&
    state.hostTransportStatus === "open" &&
    !state.writeSessionEnded &&
    !state.accessLost &&
    state.epicDeleted === null &&
    state.getArtifactBodyAvailability(artifactId) === "ready" &&
    rooms.reconnectingByArtifactId?.[artifactId] !== true
    ? "ready"
    : "unavailable";
}

function permitsMode(
  mode: ActionMode,
  current: { canWrite: boolean; canComment: boolean; canNavigate: boolean },
  role: PermissionRole | null,
): boolean {
  switch (mode) {
    case "write":
      return current.canWrite && isEditableRole(role);
    case "comment":
      return current.canComment && role !== null;
    case "navigate":
      return current.canNavigate && role !== null;
  }
}

function subscribeActionReadiness(
  handle: OpenEpicStoreHandle,
  observeController: boolean,
  listener: () => void,
): () => void {
  const stopStore = handle.store.subscribe(listener);
  const stopController = observeController
    ? getEpicSessionController().subscribe(listener)
    : () => undefined;
  return () => {
    stopStore();
    stopController();
  };
}

/** The displayed body can outlive its server; only local editing uses that grant. */
export function useArtifactServerActions(args: {
  readonly handle: OpenEpicStoreHandle;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly artifactId: string;
  readonly artifactKind: string;
  readonly held: boolean;
  readonly editable: boolean;
  readonly canDraftComment: boolean;
  readonly hasRole: boolean;
}) {
  const {
    handle,
    epicId,
    viewTabId,
    artifactId,
    artifactKind,
    held,
    editable,
    canDraftComment,
    hasRole,
  } = args;
  const presentation = use(EpicSessionPresentationContext);
  const body = useStore(handle.store, (state) =>
    serverBodyStatus(handle, state, artifactId, artifactKind),
  );
  const serverReady =
    body === "ready" &&
    !held &&
    (presentation === null || presentation.kind === "ready");
  const isMovePending =
    held || body === "held" || presentation?.kind === "establishing";
  const blockChrome =
    isMovePending || (presentation !== null && presentation.kind !== "ready");
  const canWrite = serverReady && editable;
  const canComment = serverReady && hasRole && canDraftComment;
  const canNavigate = serverReady && hasRole;
  const current = useRef({ canWrite, canComment, canNavigate });
  useLayoutEffect(() => {
    current.current = { canWrite, canComment, canNavigate };
  }, [canWrite, canComment, canNavigate]);

  const check = useCallback(
    (mode: ActionMode): boolean => {
      const state = handle.store.getState();
      if (serverBodyStatus(handle, state, artifactId, artifactKind) !== "ready")
        return false;
      if (presentation !== null) {
        const snapshot = getEpicSessionController().readTabSnapshot(
          epicId,
          viewTabId,
        );
        if (
          snapshot.handle !== handle ||
          snapshot.presentation.kind !== "ready"
        )
          return false;
      }
      const permitted = permitsMode(
        mode,
        current.current,
        state.permissionRole,
      );
      return (
        permitted &&
        (mode === "navigate" ||
          state.artifactRooms.readOnlyByArtifactId?.[artifactId] !== true)
      );
    },
    [handle, epicId, viewTabId, artifactId, artifactKind, presentation],
  );
  const subscribeReadiness = useCallback(
    (listener: () => void) =>
      subscribeActionReadiness(handle, presentation !== null, listener),
    [handle, presentation],
  );
  const canWriteNow = useCallback(() => check("write"), [check]);
  const canCommentNow = useCallback(() => check("comment"), [check]);
  const canNavigateNow = useCallback(() => check("navigate"), [check]);
  return {
    blockChrome,
    isMovePending,
    canWrite,
    canComment,
    canNavigate,
    canWriteNow,
    canCommentNow,
    canNavigateNow,
    subscribeReadiness,
  };
}
