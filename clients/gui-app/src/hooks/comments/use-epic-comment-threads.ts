import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { UseQueryResult } from "@tanstack/react-query";
import { type CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import type {
  ListCommentThreadsRequest,
  ListCommentThreadsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hostQueryEntryKey,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { cloudReadRefusedWithoutVerdict } from "@/lib/host/cloud-verdict-preflight";
import { isLocalHomedEpicHandle } from "@/lib/epic-selectors";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";

/**
 * Query-key builder shared between the threads query and the mutation
 * invalidation paths in `use-comment-thread-mutations`. Co-located here
 * (rather than under `lib/query-keys/`) because the comment surface is the
 * sole consumer; promote when a second feature needs the same key shape.
 */
export function commentThreadsQueryKey(
  hostId: string,
  params: ListCommentThreadsRequest,
  viewerUserId: string,
): readonly unknown[] {
  return hostQueryEntryKey<HostRpcRegistry, "epic.listCommentThreads">({
    hostId,
    effectiveHostId: hostId,
    method: "epic.listCommentThreads",
    params,
    cacheKeyIdentity: [viewerUserId],
    serving: readAppServingDecision(),
  });
}

export function commentThreadsBindingKey(
  handle: OpenEpicStoreHandle | null,
  hostId: string | null,
  epicId: string,
  bindingVersion: number | null,
): readonly number[] {
  if (
    handle?.epicId !== epicId ||
    handle.hostId !== hostId ||
    bindingVersion === null
  ) {
    return [];
  }
  return [handle.store.getState().ingestFenceIdentity, bindingVersion];
}

export function useCommentThreadsReadScope(
  client: HostClient<HostRpcRegistry> | null,
  epicId: string,
) {
  const sessionHandle = useMaybeOpenEpicHandle();
  const viewerUserId = useCloudChatViewerId();
  const bindingVersion = useMaybeEpicStore(
    (state) => state.bindingVersion,
    null,
  );
  const hostId = useRequesterHostId(client);
  return {
    sessionHandle,
    hostId,
    bindingVersion,
    cacheKeyIdentity: [
      viewerUserId,
      ...commentThreadsBindingKey(
        sessionHandle,
        hostId,
        epicId,
        bindingVersion,
      ),
    ],
  };
}

export type CommentThreadsRead = ListCommentThreadsResponse & {
  readonly requestedAt: number | null;
};

export interface UseEpicCommentThreadsOptions {
  /** Disables the query when the comments view is closed for an epic so
   *  the host RPC isn't fired needlessly. */
  readonly enabled: boolean;
  /**
   * When the records lane stopped pushing, or `null` while it is up - the same
   * instant `useEpicLaneCommentThreadsDroppedAt` produces and
   * `resolveArtifactCommentThreads` orders by.
   *
   * Here it decides whether the table's poll cadence applies right now. See
   * {@link commentThreadsShouldPoll} for why the lane's liveness has to reach
   * the query at all.
   */
  readonly laneDroppedAt: number | null;
}

/**
 * Once the lane drops, the table-owned cadence keeps the foreground list
 * current. Window focus covers reads after returning from the background.
 */
export function commentThreadsShouldPoll(
  laneDroppedAt: number | null,
): boolean {
  return laneDroppedAt !== null;
}

/**
 * The read twin of `assertCommentWriteAuthorized`, taken at DISPATCH.
 *
 * `enabled: !commentsUnavailable` stops the NEXT fetch. It does not stop a
 * `refetch()` override, and it does not stop the transient-retry episode
 * already running when the session is demoted mid-flight - and a same-user
 * demotion retains the host credential those retries ride, so a cloud-backed
 * thread read could still go out after the verdict was withdrawn. That is the
 * hazard `UseHostQueryOptions.preflight` documents, and every other
 * cloud-gated read already takes it (`cloudVerdictPreflight`).
 *
 * It lives on the HOOK rather than at a call site because all three mounts -
 * the collab tile, its hover popover and the Epic sidebar - dispatch the same
 * cloud-backed read, and only the sidebar has the availability gate. The one
 * read outside it, before an edit is sent, takes it too.
 *
 * `cloudVerdictPreflight` itself is not reusable here: comments on a
 * local-homed epic are served by a local durable room and need no verdict, so
 * this takes the same current-then-retained local-home exemption the write
 * gate does, read live from the same seam.
 */
export function commentThreadReadPreflight(
  epicId: string,
  sessionHandle: OpenEpicStoreHandle | null,
): () => void {
  return () => {
    if (authorizesCloudCapability(useAuthStore.getState().status)) return;
    const handle = sessionHandle ?? getOpenEpicRegistry().peek(epicId);
    if (isLocalHomedEpicHandle(handle)) return;
    throw cloudReadRefusedWithoutVerdict("epic.listCommentThreads");
  };
}

/**
 * TanStack Query backed read of the host's comment thread snapshot for a
 * single artifact. The host `epic.listCommentThreads` resolver wraps
 * `CommentThreadManager.readArtifactCommentThreads`, which is fed by the
 * artifact room's `TiptapCollabProvider` Y.Doc, cloud-backed or locally
 * durable. Mutations from gui-app + Views land in the same Y.Doc, so this
 * query always returns the union of writers.
 *
 * This query uses a 15-second stale window. The table-owned cadence applies
 * while the records lane is down or has yet to speak for this artifact.
 *
 * `client` is the caller's, and there is deliberately no app-wide wrapper: every
 * mount of this query is Epic-scoped - the collab TILE and its hover popover
 * (tab client), and the Epic sidebar (session client). An app-wide read here
 * asked the machine the app happened to be pointed at for another host's
 * threads during an A→B re-point, and keyed the cache under that host (D15).
 */
export function useEpicCommentThreadsForClient(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly artifactType: CommentArtifactKind;
  readonly artifactId: string;
  readonly options: UseEpicCommentThreadsOptions;
}): UseQueryResult<CommentThreadsRead, HostRpcError> {
  const { client, epicId, artifactType, artifactId, options } = args;
  const laneAnswered = useMaybeEpicStore(
    (state) => Object.hasOwn(state.commentThreads.byArtifactId, artifactId),
    false,
  );
  const { sessionHandle, hostId, bindingVersion, cacheKeyIdentity } =
    useCommentThreadsReadScope(client, epicId);
  return useHostQueryWithResponseMap({
    cacheKeyIdentity,
    client,
    method: "epic.listCommentThreads",
    params: { epicId, artifactType, artifactId },
    preflight: commentThreadReadPreflight(epicId, sessionHandle),
    captureRequestContext: Date.now,
    mapResponse: ({ response, requestContext }) => {
      const handle = sessionHandle ?? getOpenEpicRegistry().peek(epicId);
      const state = handle?.store.getState();
      const records =
        handle?.epicId === epicId &&
        handle.hostId === hostId &&
        (sessionHandle === null || state?.bindingVersion === bindingVersion)
          ? state
          : undefined;
      return {
        threads:
          records?.filterAcknowledgedCommentThreads(
            artifactId,
            response.threads,
          ) ?? response.threads,
        requestedAt: requestContext ?? null,
      };
    },
    options: {
      enabled: options.enabled,
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      // An open stream can serve artifacts before it has read their comment
      // rooms. A disabled query (the hover popover) still never fires traffic.
      poll: !laneAnswered || commentThreadsShouldPoll(options.laneDroppedAt),
    },
  });
}
