import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type Mutation } from "@tanstack/react-query";
import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { artifactSubtreeIds } from "@/stores/epics/open-epic/artifact-record";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { useIndexAuthorityEpoch } from "./use-drawn-index-answer";
import { useEpicDeleteArtifact } from "./use-epic-node-mutations";
import {
  unavailableArtifactDelete,
  useEpicIndexArtifactDelete,
} from "./use-epic-index-artifact-delete";
import { useEpicSessionHostClient } from "./use-epic-session-host-client";

const noSubscription = (): (() => void) => () => undefined;

function queuedRowDelete(state: OpenEpicState, artifactId: string): boolean {
  return state.writeCommands.some(
    (command) =>
      command.state === "pending" &&
      command.intent.kind === "delete-artifact" &&
      command.intent.artifactId === artifactId &&
      command.intent.fromSelection !== true &&
      (command.intent.confirmedWitness !== undefined ||
        (state.artifactDeleteView?.pendingCommandIds.includes(
          command.commandId,
        ) ??
          true)),
  );
}

function useArtifactRowDeleteScope(
  handle: OpenEpicStoreHandle | null,
  artifactId: string,
) {
  const session = useArtifactIndexDisplaySession();
  const active = useArtifactIndexSession();
  const epoch = useIndexAuthorityEpoch(active);
  const client = useEpicSessionHostClient();
  const subscribe = useCallback(
    (onChange: () => void) =>
      session === null || client === null
        ? noSubscription()
        : client.onChange(onChange),
    [client, session],
  );
  const readHostId = useCallback(
    () =>
      session === null
        ? (handle?.hostId ?? null)
        : (client?.getActiveHostId() ?? null),
    [client, handle, session],
  );
  const hostId = useSyncExternalStore(subscribe, readHostId, readHostId);
  const store = session === null ? handle?.store : undefined;
  const readDeleteView = useCallback(
    () => store?.getState().artifactDeleteView?.id ?? null,
    [store],
  );
  const deleteView = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    readDeleteView,
    readDeleteView,
  );
  const mutationKey = [
    ...epicMutationKeys.deleteArtifact(),
    "row",
    handle?.epicId ?? null,
    hostId,
    artifactId,
    epoch,
  ];
  const predicate = useCallback(
    ({ meta, state: { variables } }: Mutation) =>
      meta !== undefined &&
      meta.handle === handle &&
      meta.session === session &&
      meta.active === active &&
      meta.client === client &&
      (session !== null ||
        (typeof variables === "object" &&
          variables !== null &&
          "artifactDeleteView" in variables &&
          variables.artifactDeleteView === deleteView)),
    [active, client, deleteView, handle, session],
  );
  return {
    session,
    meta: { handle, session, active, client },
    filters: { mutationKey, exact: true, predicate },
  };
}

/** The pending delete belongs to the task, including when its row is redrawn. */
export function useArtifactRowDeletePending(artifactId: string): boolean {
  const handle = useMaybeOpenEpicHandle();
  const { session, filters } = useArtifactRowDeleteScope(handle, artifactId);
  const store = session === null ? handle?.store : undefined;
  const readQueue = useCallback(
    () => store !== undefined && queuedRowDelete(store.getState(), artifactId),
    [artifactId, store],
  );
  const queued = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    readQueue,
    readQueue,
  );
  // The mutation also covers admission before the worker projects the queue.
  const pressed = useIsMutatingOf(filters) > 0;
  return queued || pressed;
}

export function useArtifactRowDelete(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string;
  readonly onDeleted: () => void;
}) {
  const { epicId, tabId, artifactId, onDeleted } = args;
  const handle = useOpenEpicHandle();
  const { session, meta, filters } = useArtifactRowDeleteScope(
    handle,
    artifactId,
  );
  const indexDelete = useEpicIndexArtifactDelete(session);
  const deleteArtifact = useEpicDeleteArtifact(artifactId);
  const queries = useQueryClient();

  const capture = (): (() => Promise<void>) | null => {
    const action = session === null ? null : indexDelete.begin();
    if (session !== null && action === null) {
      toastFromHostError(
        unavailableArtifactDelete(),
        "Couldn't delete artifact.",
      );
      return null;
    }
    const ids =
      session === null
        ? artifactSubtreeIds(handle.store.getState().artifacts, artifactId)
        : [artifactId];
    const cards = beginArtifactDeletionCards(
      tabId,
      ids,
      session === null ? handle : null,
    );

    if (session === null || action === null) {
      const done = Promise.withResolvers<void>();
      deleteArtifact.mutate(
        { epicId, artifactId },
        {
          onSuccess: () => {
            try {
              cards.acknowledge();
              onDeleted();
            } finally {
              done.resolve();
            }
          },
          onError: () => {
            cards.release();
            done.resolve();
          },
        },
      );
      return () => done.promise;
    }

    return async () => {
      try {
        const result = await action.send(artifactId);
        if (result.outcome === "deleted") {
          action.invalidateDeletedArtifacts();
          if (action.current() && !action.restoredAfterPress(artifactId))
            onDeleted();
        } else if (action.mayReport()) {
          if (result.outcome === "unknown") toastIndeterminateHostWrite();
          else toastFromHostError(result.error, "Couldn't delete artifact.");
        }
      } finally {
        cards.release();
      }
    };
  };
  const request = usePressCapturedMutation(capture, {
    mutationKey: filters.mutationKey,
    meta,
    retry: false,
    mutationFn: async (
      _input: { readonly artifactDeleteView: string | null } | undefined,
      run,
    ) => run?.(),
  });

  return {
    remove: () => {
      if (
        queries.isMutating(filters) > 0 ||
        (session === null && deleteArtifact.isPending)
      )
        return;
      request.mutate(
        session === null
          ? {
              artifactDeleteView:
                handle.store.getState().artifactDeleteView?.id ?? null,
            }
          : undefined,
      );
    },
  };
}
