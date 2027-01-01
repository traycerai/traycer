import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type Mutation } from "@tanstack/react-query";
import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { epicMutationKeys } from "@/lib/query-keys";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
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
  const mutationKey = [
    ...epicMutationKeys.deleteArtifact(),
    "row",
    handle?.epicId ?? null,
    hostId,
    artifactId,
    epoch,
  ];
  const predicate = useCallback(
    ({ meta }: Mutation) =>
      meta !== undefined &&
      meta.handle === handle &&
      meta.session === session &&
      meta.active === active &&
      meta.client === client,
    [active, client, handle, session],
  );
  return {
    session,
    meta: { handle, session, active, client },
    filters: { mutationKey, exact: true, predicate },
  };
}

function pressedDeleteView({
  state: { variables },
}: Mutation): string | null | undefined {
  if (
    typeof variables !== "object" ||
    variables === null ||
    !("artifactDeleteView" in variables)
  )
    return undefined;
  const view = variables.artifactDeleteView;
  return view === null || typeof view === "string" ? view : undefined;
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
  // The mutation covers admission before the queue projects the command.
  // Only rows with a pending press need to observe the current view.
  const pressed = useMutationStateOf(
    { ...filters, status: "pending" },
    pressedDeleteView,
  );
  const viewStore = pressed.length > 0 ? store : undefined;
  const readDeleteView = useCallback(
    () => viewStore?.getState().artifactDeleteView?.id ?? null,
    [viewStore],
  );
  const deleteView = useSyncExternalStore(
    viewStore?.subscribe ?? noSubscription,
    readDeleteView,
    readDeleteView,
  );
  return (
    queued ||
    (session === null ? pressed.includes(deleteView) : pressed.length > 0)
  );
}

export function useArtifactRowDelete(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string;
  readonly navigateNested: NavigateNestedFocus;
}) {
  const { epicId, tabId, artifactId, navigateNested } = args;
  const handle = useOpenEpicHandle();
  const { session, meta, filters } = useArtifactRowDeleteScope(
    handle,
    artifactId,
  );
  const indexDelete = useEpicIndexArtifactDelete(session);
  const deleteArtifact = useEpicDeleteArtifact(artifactId);
  const queries = useQueryClient();

  const capture = (
    input: { readonly artifactDeleteView: string | null } | undefined,
  ): (() => Promise<void>) | null => {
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
    const instanceId = findOpenArtifactInTab(tabId, artifactId)?.instanceId;
    const cards = beginArtifactDeletionCards(
      tabId,
      ids,
      session === null ? handle : null,
    );

    const finishDeleted = () => {
      const shouldClose =
        instanceId !== undefined && cards.ownsOpenTile(instanceId);
      if (session === null) cards.acknowledge();
      if (!shouldClose) return;

      const canvasStore = useEpicCanvasStore.getState();
      const canvas = canvasStore.canvasByTabId[tabId];
      if (canvas?.tilesByInstanceId[instanceId]?.id !== artifactId) return;
      const pane = collectPanes(canvas.root).find((candidate) =>
        candidate.tabInstanceIds.includes(instanceId),
      );
      if (pane === undefined) return;
      navigateNested(
        epicId,
        tabId,
        () =>
          canvasStore.prepareCloseCanvasTabFocusTarget(
            tabId,
            pane.id,
            instanceId,
          ),
        "user",
      );
    };

    if (session === null || action === null) {
      const done = Promise.withResolvers<void>();
      deleteArtifact.mutate(
        {
          epicId,
          artifactId,
          artifactDeleteView: input?.artifactDeleteView ?? null,
        },
        {
          onSuccess: () => {
            try {
              finishDeleted();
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
            finishDeleted();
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
    mutationFn: async (_input, run) => run?.(),
  });

  return {
    remove: () => {
      const artifactDeleteView =
        handle.store.getState().artifactDeleteView?.id ?? null;
      if (
        queries.isMutating({
          ...filters,
          predicate: (mutation) =>
            filters.predicate(mutation) &&
            (session !== null ||
              pressedDeleteView(mutation) === artifactDeleteView),
        }) > 0 ||
        (session === null && deleteArtifact.isPending)
      )
        return;
      request.mutate(session === null ? { artifactDeleteView } : undefined);
    },
  };
}
