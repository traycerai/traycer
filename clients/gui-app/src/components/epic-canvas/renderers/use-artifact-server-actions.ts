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
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  readArtifactPin,
  useArtifactPinOn,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";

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

/**
 * Where the body's artifact record is read: the task's projection, which must
 * hold it live as the body's kind, or, where the task is read through the
 * index lane, its pin, which stands for the body only on a current live answer
 * of the body's kind.
 */
type BodyRecord =
  | { readonly source: "projection"; readonly kind: string }
  | { readonly source: "pin"; readonly stands: boolean };

function bodyRecord(
  view: ArtifactPinView | null,
  artifactKind: string,
): BodyRecord {
  if (view === null) return { source: "projection", kind: artifactKind };
  return {
    source: "pin",
    stands: view.state === "live" && view.row.artifact.kind === artifactKind,
  };
}

function recordStands(
  state: OpenEpicState,
  artifactId: string,
  record: BodyRecord,
): boolean {
  if (record.source === "pin") return record.stands;
  return (
    !Object.hasOwn(state.deletedArtifacts.byId, artifactId) &&
    Object.hasOwn(state.artifacts.byId, artifactId) &&
    state.artifacts.byId[artifactId].kind === record.kind
  );
}

/** Whether the server that holds the task can take a write to this body now. */
export function serverBodyStatus(
  handle: OpenEpicStoreHandle,
  state: OpenEpicState,
  artifactId: string,
  record: BodyRecord,
): "ready" | "held" | "unavailable" {
  if (state.poolTaskStatus === "replace") return "held";
  const rooms = state.artifactRooms;
  if (state.installedArm === "lanes") {
    if (displayIsSuspended(handle, state, artifactId))
      return state.getArtifactFragment(artifactId) === null
        ? "unavailable"
        : "held";
  }
  return recordStands(state, artifactId, record) &&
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
  indexSession: ArtifactIndexSession | null,
  observeController: boolean,
  listener: () => void,
): () => void {
  const stopStore = handle.store.subscribe(listener);
  const stopPins = indexSession?.store.subscribe(listener) ?? (() => undefined);
  const stopController = observeController
    ? getEpicSessionController().subscribe(listener)
    : () => undefined;
  return () => {
    stopStore();
    stopPins();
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
  // Where the task is read through the index lane, the body holds its
  // artifact's pin and writes only while it answers live, of this kind.
  const indexSession = useArtifactIndexSession();
  const view = useArtifactPinOn(indexSession, artifactId, "row");
  const record = bodyRecord(view, artifactKind);
  const body = useStore(handle.store, (state) =>
    serverBodyStatus(handle, state, artifactId, record),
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
      const recordNow = bodyRecord(
        indexSession === null
          ? null
          : readArtifactPin(indexSession, artifactId, "row"),
        artifactKind,
      );
      if (serverBodyStatus(handle, state, artifactId, recordNow) !== "ready")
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
    [
      handle,
      epicId,
      viewTabId,
      artifactId,
      artifactKind,
      presentation,
      indexSession,
    ],
  );
  const subscribeReadiness = useCallback(
    (listener: () => void) =>
      subscribeActionReadiness(
        handle,
        indexSession,
        presentation !== null,
        listener,
      ),
    [handle, indexSession, presentation],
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
