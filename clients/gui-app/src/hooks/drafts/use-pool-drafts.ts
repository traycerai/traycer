import { createElement, use, useEffect, useRef } from "react";
import {
  QueryClientContext,
  queryOptions,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFunction,
  type QueryKey,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftsListResponse } from "@traycer/protocol/host";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import {
  onWritePress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { rebindCloudDraftImageClientForHost } from "@/lib/drafts/cloud-draft-image-recovery";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import {
  draftsCloudScopeId,
  setPoolDraftsCloudScopeId,
} from "@/lib/drafts/draft-mirror-coordinator";
import { useCloudDraftsIngest } from "./use-cloud-drafts-ingest";
import { usePoolViewerClient } from "@/hooks/host/use-pool-viewer-client";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  readCloudDraft,
  type CloudDraftReadOutcome,
} from "@/lib/drafts/cloud-draft-reader";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import type { CoveredDraftState } from "@/lib/drafts/covered-drafts";
import {
  deletePoolDraft,
  savePoolDraft,
  type PoolDraft,
  type PoolDraftRow,
  type PoolDraftSaveResult,
} from "@/lib/drafts/pool-drafts";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { queryClient as appQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  withHostMutationErrorBoundary,
  withHostQueryErrorBoundary,
} from "@/lib/query/host-query-error-boundary";
import {
  authorizesCloudCapability,
  type AuthState,
  useAuthStore,
} from "@/stores/auth/auth-store";

const checkListAccess = cloudVerdictPreflight("drafts.list");
const snapshotOptions = {
  retry: false,
  gcTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

function draftViewer(state: AuthState): string | null {
  return authorizesCloudCapability(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

export function poolDraftListOptions(
  viewer: string | null,
  client: HostClient<HostRpcRegistry> | null,
) {
  return queryOptions<DraftsListResponse>({
    ...snapshotOptions,
    staleTime: Infinity,
    queryKey: [
      ...hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.list"),
      viewer,
    ],
    queryFn:
      client === null || viewer === null
        ? skipToken
        : ({ signal }) =>
            withHostQueryErrorBoundary("drafts.list", () => {
              checkListAccess();
              if (client.getRequestContextUserId() !== viewer)
                throw hostClientUnavailableError("drafts.list");
              return client.requestAsVersion(
                "drafts.list",
                {},
                { ...DRAFT_LIST_OPTIONS, signal },
              );
            }),
  });
}

export function usePoolDraftList(
  {
    client,
    viewer: account,
  }: {
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly viewer: string | null;
  },
  source: "ingest" | "dialog" | "picker",
) {
  const viewer = client === null ? null : account;
  const query = useQuery(
    {
      ...poolDraftListOptions(viewer, client),
      enabled: client !== null && source !== "picker",
      refetchOnMount: source === "dialog" ? "always" : false,
    },
    use(QueryClientContext) ?? appQueryClient,
  );
  const scopeId = query.data?.scopeId ?? null;
  const listed = query.isSuccess;
  useEffect(() => {
    if (listed && viewer !== null) setPoolDraftsCloudScopeId(viewer, scopeId);
  }, [listed, viewer, scopeId]);
  return query;
}

/** Only the serving peer may install published replicas in the local stores. */
export function PoolDraftsIngestMount() {
  return useServedByCloud() ? createElement(PoolDraftsIngest) : null;
}

function PoolDraftsIngest(): null {
  const pool = usePoolViewerClient();
  const { client } = pool;
  useEffect(() => {
    if (client !== null)
      rebindCloudDraftImageClientForHost(POOL_HOST_ID, client);
  }, [client]);
  usePoolDraftList(pool, "ingest");
  useCloudDraftsIngest(client, client === null ? null : POOL_HOST_ID);
  return null;
}

/** The picker only observes the account snapshot. Opening the dialog refreshes it. */
export function usePoolDrafts(refreshOnOpen: boolean) {
  return usePoolDraftList(
    usePoolViewerClient(),
    refreshOnOpen ? "dialog" : "picker",
  );
}

/** Reads a list again. False when that read failed. */
async function readListAgain(
  queryClient: QueryClient,
  queryKey: QueryKey,
): Promise<boolean> {
  const loading = queryClient.getQueryState(queryKey);
  await queryClient.invalidateQueries({ queryKey, exact: true });
  // A first load in flight may have read before the change, and the
  // invalidation only joined it. However many changes it joined, one more
  // read after it has them all.
  if (loading?.data === undefined && loading?.fetchStatus === "fetching") {
    await queryClient.invalidateQueries(
      { queryKey, exact: true },
      { cancelRefetch: false },
    );
  }
  return queryClient.getQueryState(queryKey)?.status !== "error";
}

/** Reads the cloud's lists again. False when one was not read. */
async function refreshPoolDrafts(
  queryClient: QueryClient,
  viewerUserId: string | null,
  /** The scope whose cloud directory is read too, or null for the list alone. */
  directoryScopeId: string | null,
): Promise<boolean> {
  if (
    viewerUserId === null ||
    viewerUserId !== draftViewer(useAuthStore.getState())
  )
    return false;
  const reads = [
    readListAgain(
      queryClient,
      poolDraftListOptions(viewerUserId, null).queryKey,
    ),
  ];
  // A landing draft also has a local mirror. The directory's normal ingest
  // and absence sweep reconcile it without disturbing unsaved local edits.
  if (directoryScopeId !== null) {
    reads.push(
      readListAgain(
        queryClient,
        cloudChatListQueryKey({
          hostId: POOL_HOST_ID,
          taskId: directoryScopeId,
          viewerUserId,
        }),
      ),
    );
  }
  return (await Promise.all(reads)).every((read) => read);
}

/** The change count each query client's lists were last read at. */
const listsReadAt = new WeakMap<QueryClient, number>();

/**
 * For a surface that shows the person's cloud drafts. While it is on screen
 * it keeps the change stream open, and the cloud's lists are read again once
 * for each change another device made: at the change, or as soon as the
 * window or the surface is shown again.
 */
export function useCloudDraftListsFollowChanges(onScreen: boolean): void {
  const queryClient = use(QueryClientContext) ?? appQueryClient;
  useEffect(() => {
    if (!onScreen) return;
    const readWhenBehind = (): void => {
      const count = cloudDraftChanges.changeCount();
      const readAt = listsReadAt.get(queryClient) ?? 0;
      if (document.visibilityState !== "visible" || count === readAt) return;
      // Before the answer, so that a second surface does not read too.
      listsReadAt.set(queryClient, count);
      void refreshPoolDrafts(
        queryClient,
        draftViewer(useAuthStore.getState()),
        cloudDraftChanges.scopeId() ?? draftsCloudScopeId(POOL_HOST_ID),
      ).then((read) => {
        // What was not read is tried again when a surface is next shown.
        if (!read && listsReadAt.get(queryClient) === count)
          listsReadAt.set(queryClient, readAt);
      });
    };
    const unfollow = cloudDraftChanges.follow(readWhenBehind);
    document.addEventListener("visibilitychange", readWhenBehind);
    readWhenBehind();
    return () => {
      unfollow();
      document.removeEventListener("visibilitychange", readWhenBehind);
    };
  }, [onScreen, queryClient]);
}

/** Only the opened row needs its head. A listing carries no hand-back marker. */
export function usePoolDraftEditableHere(row: PoolDraftRow): boolean {
  const { client, viewer: ownerUserId } = usePoolViewerClient();
  const taskId = row.poolScopeId ?? null;
  const identity =
    taskId === null || ownerUserId === null
      ? null
      : { taskId, ownerUserId, chatId: row.id };
  const readHead: QueryFunction<CloudDraftReadOutcome> | typeof skipToken =
    client === null || identity === null
      ? skipToken
      : ({ signal }) =>
          withHostQueryErrorBoundary("epic.resolveCloudChatHead", () =>
            readCloudDraft({
              identity,
              sha256Hex: webCryptoSha256Hex,
              port: createHostCloudChatReadPort(
                client,
                () => authorizesCloudCapability(useAuthStore.getState().status),
                signal,
              ),
            }),
          );
  const head = useQuery(
    queryOptions({
      ...snapshotOptions,
      queryKey: [
        ...hostQueryKeys.methodScope(POOL_HOST_ID, "epic.resolveCloudChatHead"),
        identity,
        "draft",
      ],
      queryFn: readHead,
    }),
  );
  return (
    head.data?.kind === "ok" &&
    head.data.record.kind === "draft" &&
    head.data.record.surfaceKind === row.poolDraft.kind &&
    head.data.record.hostLocal.hostId === row.ownerHostId &&
    head.data.record.hostLocal.handsBackPoolEdits === true
  );
}

export interface PoolDraftSavePress {
  readonly viewer: string | null;
  readonly write: WritePress;
}

export function useSavePoolDraft() {
  const { client, viewer } = usePoolViewerClient();
  const queryClient = useQueryClient();
  const takeWritePress = useWritePress();
  const landingSaved = useRef(false);
  const { mutateAsync } = useMutation<
    PoolDraftSaveResult,
    HostRpcError,
    {
      readonly draft: PoolDraft;
      readonly content: JsonContent;
      readonly openedOn: CoveredDraftState | null;
      readonly press: PoolDraftSavePress;
    }
  >({
    mutationKey: hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.upsert"),
    mutationFn: ({ draft, content, openedOn, press }) =>
      withHostMutationErrorBoundary<PoolDraftSaveResult>(
        "drafts.upsert",
        async () => {
          if (
            client === null ||
            press.viewer === null ||
            press.viewer !== draftViewer(useAuthStore.getState()) ||
            press.viewer !== client.getRequestContextUserId()
          )
            throw hostClientUnavailableError("drafts.upsert");
          const saved = await onWritePress(
            press.write,
            "drafts.upsert",
            null,
            () => savePoolDraft(client, draft, content, openedOn),
          );
          if (typeof saved === "string") return saved;
          if (
            !writePressEnded(press.write) &&
            press.viewer === draftViewer(useAuthStore.getState())
          ) {
            landingSaved.current = saved.kind === "landing";
            queryClient.setQueryData(
              poolDraftListOptions(press.viewer, client).queryKey,
              (list) =>
                list && {
                  ...list,
                  drafts: list.drafts.map((row) =>
                    row.draftId === saved.draftId ? saved : row,
                  ),
                },
            );
          }
          return "saved";
        },
      ),
    gcTime: 0,
  });
  return {
    capture: (): PoolDraftSavePress => ({ viewer, write: takeWritePress() }),
    mutateAsync,
    refresh: () =>
      void refreshPoolDrafts(
        queryClient,
        viewer,
        landingSaved.current ? draftsCloudScopeId(POOL_HOST_ID) : null,
      ),
  };
}

export function useDeletePoolDraft() {
  const { client, viewer } = usePoolViewerClient();
  const queryClient = use(QueryClientContext) ?? appQueryClient;
  return useMutation<
    boolean,
    HostRpcError,
    {
      readonly draftId: string;
      readonly ownerHostId: string | null;
      readonly landing: boolean;
      readonly press: WritePress;
      readonly clearMirror: (() => void) | null;
    }
  >(
    {
      mutationKey: hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.delete"),
      mutationFn: ({ draftId, ownerHostId, press }) =>
        withHostMutationErrorBoundary("drafts.delete", () => {
          if (client === null)
            throw hostClientUnavailableError("drafts.delete");
          return onWritePress(press, "drafts.delete", null, () =>
            deletePoolDraft(client, draftId, ownerHostId),
          );
        }),
      gcTime: 0,
      onSuccess: (deleted, { landing, press, clearMirror }) => {
        if (
          deleted &&
          viewer !== null &&
          viewer === draftViewer(useAuthStore.getState()) &&
          !writePressEnded(press)
        ) {
          clearMirror?.();
        }
        void refreshPoolDrafts(
          queryClient,
          viewer,
          landing ? draftsCloudScopeId(POOL_HOST_ID) : null,
        );
      },
    },
    queryClient,
  );
}
