import { useLayoutEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  useHostMutation,
  hostClientUnavailableError,
} from "@/hooks/host/use-host-query";
import {
  useWritePress,
  writePressEnded,
  writePressTold,
  type WritePress,
} from "@/hooks/use-write-press";
import type { HostRpcRegistry } from "@/lib/host";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { limitHostWriteReplay } from "@/lib/host/host-write-replay";
import { ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { epicMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { isEditableRole } from "@/lib/epic-permissions";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexArtifactRestoredAfter } from "@/stores/epics/artifact-index/artifact-index-record-evidence";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useEpicSessionHostClient } from "./use-epic-session-host-client";

const METHOD = "epic.deleteArtifact";

interface DeleteArtifactRequest {
  readonly epicId: string;
  readonly artifactId: string;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly key: string;
  readonly signal: AbortSignal;
  readonly press: WritePress;
}

export type IndexArtifactDeleteResult =
  | { readonly outcome: "deleted" }
  | { readonly outcome: "unknown" }
  | { readonly outcome: "refused"; readonly error: HostRpcError };

export function useEpicIndexArtifactDelete(
  session: ArtifactIndexSession | null,
) {
  const active = useArtifactIndexSession();
  const client = useEpicSessionHostClient();
  const handle = useMaybeOpenEpicHandle();
  const takePress = useWritePress();
  const queries = useQueryClient();
  const binding = useRef<{
    session: typeof session;
    active: typeof active;
    client: typeof client;
    handle: typeof handle;
    ended: AbortController;
  } | null>(null);
  useLayoutEffect(() => {
    binding.current = {
      session,
      active,
      client,
      handle,
      ended: new AbortController(),
    };
    const held = binding.current;
    return () => {
      binding.current = null;
      held.ended.abort();
    };
  }, [active, client, handle, session]);

  const mutation = useHostMutation<
    HostRpcRegistry,
    typeof METHOD,
    unknown,
    DeleteArtifactRequest
  >({
    client: ({ requester }) => requester,
    method: METHOD,
    mapVariables: ({ epicId, artifactId }) => ({ epicId, artifactId }),
    idempotencyKey: ({ key }) => key,
    dispatchSignalFor: ({ signal }) => signal,
    writePressFor: ({ press }) => press,
    options: { mutationKey: epicMutationKeys.deleteArtifact(), retry: false },
  });

  const begin = () => {
    const held = binding.current;
    const hostId = client?.getActiveHostId() ?? null;
    if (
      session === null ||
      client === null ||
      handle === null ||
      hostId === null ||
      held?.session !== session ||
      held.active !== session ||
      held.client !== client ||
      held.handle !== handle
    )
      return null;
    const before = session.store.getState();
    const press = takePress();
    // The retained lane can confirm before the controls redraw it as active.
    const acceptsReceipt = () => {
      const bound = binding.current;
      const state = session.store.getState();
      return (
        (bound === null ||
          (bound.session === session &&
            bound.client === client &&
            bound.handle === handle)) &&
        client.getActiveHostId() === hostId &&
        state.authorityEpoch === before.authorityEpoch &&
        state.indexConfirmed &&
        readNegotiatedMethodVersion(hostId, METHOD) !== false &&
        !writePressEnded(press)
      );
    };
    // The delete can remove its row and refresh the index before the reply.
    // Dispatch and row effects still belong to the confirmation at the press.
    const current = () =>
      binding.current === held &&
      acceptsReceipt() &&
      session.store.getState().indexConfirmations === before.indexConfirmations;
    const canSend = () =>
      current() &&
      isEditableRole(actingPermissionRole(handle.store.getState()));
    if (!canSend()) return null;
    const deleteRequester = client.createRequesterForHostId(hostId);
    const dispatchSignal = guardHostDispatch(
      new AbortController().signal,
      canSend,
    );
    const send = async (
      artifactId: string,
    ): Promise<IndexArtifactDeleteResult> => {
      if (!current()) return { outcome: "unknown" };
      try {
        const key = crypto.randomUUID();
        const signal =
          hostId === POOL_HOST_ID
            ? dispatchSignal
            : limitHostWriteReplay(
                dispatchSignal,
                ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS,
                undefined,
              );
        const { deleted, committedSeq } = await mutation.mutateAsync({
          epicId: session.epicId,
          artifactId,
          requester: deleteRequester,
          key,
          signal,
          press,
        });
        if (deleted && committedSeq !== null && acceptsReceipt()) {
          handle.store
            .getState()
            .noteArtifactWriteReceipt(
              key,
              { kind: "delete-artifact", artifactId },
              before.authorityEpoch,
              committedSeq,
            );
        }
        if (!current()) {
          return {
            outcome: deleted && acceptsReceipt() ? "deleted" : "unknown",
          };
        }
        if (!deleted) {
          return {
            outcome: "refused",
            error: toHostRpcError(new Error("Deletion was refused."), METHOD),
          };
        }
        return { outcome: "deleted" };
      } catch (cause: unknown) {
        if (!current()) return { outcome: "unknown" };
        const error = toHostRpcError(cause, METHOD);
        return hostWriteFailureOutcome(error, hostId) === "unknown"
          ? { outcome: "unknown" }
          : { outcome: "refused", error };
      }
    };
    return {
      hostId,
      send,
      current,
      restoredAfterPress: (artifactId: string) =>
        indexArtifactRestoredAfter(
          session.store.getState(),
          before,
          artifactId,
        ),
      watchInvalidation: (invalidate: () => void) => {
        const check = () => {
          if (!current()) invalidate();
        };
        const unwatchClient = client.onChange(check);
        const unwatchIndex = session.store.subscribe(check);
        held.ended.signal.addEventListener("abort", check);
        check();
        return () => {
          unwatchClient();
          unwatchIndex();
          held.ended.signal.removeEventListener("abort", check);
        };
      },
      mayReport: () => writePressTold(press),
      invalidateDeletedArtifacts: () => {
        void queries.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            hostId,
            "epic.deletedArtifacts.list",
          ),
        });
      },
    };
  };
  return { begin, mutation };
}

/** A missing binding is a refusal before any request leaves. */
export function unavailableArtifactDelete(): HostRpcError {
  return hostClientUnavailableError(METHOD);
}
