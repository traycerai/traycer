import { useQueryClient } from "@tanstack/react-query";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import type {
  CreateCommentThreadRequest,
  ReplyToCommentThreadRequest,
  EditCommentRequest,
  DeleteCommentRequest,
  SetCommentThreadResolvedRequest,
  DeleteCommentThreadRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { extractUserMentionIds } from "@traycer/protocol/notifications/comment-notification-utils";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  commentThreadsBindingKey,
  commentThreadsQueryKey,
  type CommentThreadsRead,
} from "./use-epic-comment-threads";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { isLocalHomedEpicHandle } from "@/lib/epic-selectors";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { toast } from "sonner";

/**
 * Thrown from every `onMutate` below when the session holds no cloud verdict
 * and the epic is not local-homed. Comment writes go to the cloud-backed
 * artifact room through the Epic session's local-host context, whose wire
 * connection does not carry the renderer's verdict - so a draft or thread
 * control still rendered after a demotion could otherwise spend the retained
 * credential. The gate is re-read HERE, at dispatch, not only where
 * `useEpicCommentRoomAvailability` rendered (or hid) the control. Same shape
 * as the chat-sharing writes' `CHAT_SHARING_UNAUTHORIZED_MESSAGE`.
 */
export const COMMENT_WRITE_UNAUTHORIZED_MESSAGE =
  "comment write refused: the session holds no cloud verdict";

const UNVERIFIED_COMMENT_TOAST =
  "Your sign-in couldn't be confirmed, so comment changes are paused.";

function assertCommentWriteAuthorized(
  epicId: string,
  sessionHandle: OpenEpicStoreHandle | null,
): void {
  if (authorizesCloudCapability(useAuthStore.getState().status)) return;
  // The local-home exemption, read LIVE at dispatch from the epic session's
  // current-then-retained durability statement - the selection
  // `useEpicCommentRoomAvailability` rendered the control from, so a
  // reconnect beat that clears the cycle's status cannot refuse a write the
  // surface is still offering. The surrounding session tree's handle first
  // (every comment surface mounts inside one), the registered session
  // otherwise - the same seam `useRegisteredEpicLocalHome` reads. An epic
  // with neither is not provably local and reads as cloud.
  const handle = sessionHandle ?? getOpenEpicRegistry().peek(epicId);
  if (isLocalHomedEpicHandle(handle)) return;
  throw new Error(COMMENT_WRITE_UNAUTHORIZED_MESSAGE);
}

function commentWriteErrorToast(error: HostRpcError, fallback: string): void {
  if (error.message === COMMENT_WRITE_UNAUTHORIZED_MESSAGE) {
    toast.error(UNVERIFIED_COMMENT_TOAST);
    return;
  }
  toastFromHostError(error, fallback);
}

/**
 * Mutation hooks for the host comment-thread RPC surface.
 *
 * After every successful mutation the cached
 * `epic.listCommentThreads` query for the targeted artifact is invalidated,
 * so the sidebar + decoration plugin re-render against the host's
 * authoritative thread snapshot. We don't apply optimistic updates: the
 * host ack is fast and the underlying Y.Doc state propagates through the
 * `/stream` transport anyway, so optimistic mutation would just race the
 * incoming CRDT update.
 *
 * Each mutation captures the active host id in `onMutate` and reuses that
 * captured id for cache writes/invalidation. Reading `getActiveHostId()`
 * at success time would target whichever host is bound at that moment -
 * if the user switches hosts mid-flight, the in-flight ack would land on
 * the new host's cache while the original host's thread list stays
 * stale.
 *
 * Every hook here takes its `client` from the caller and there is no app-wide
 * wrapper: both mount contexts are Epic-scoped (the collab tile's floating
 * draft, the Epic sidebar's thread cards). An app-wide read wrote the comment
 * to whichever host the app was pointed at, and then invalidated THAT host's
 * cache key - so the surface the user was looking at never refreshed (D15).
 */
interface MutationContext {
  readonly hostId: string | null;
}

interface DeleteThreadMutationContext {
  readonly queryKey: readonly unknown[] | null;
  readonly recordScope: {
    readonly handle: OpenEpicStoreHandle;
    readonly bindingVersion: number;
  } | null;
}

function useThreadInvalidator(): (
  hostId: string | null,
  epicId: string,
  artifactType: CommentArtifactKind,
  artifactId: string,
) => void {
  const queryClient = useQueryClient();
  return (hostId, epicId, artifactType, artifactId) => {
    if (hostId === null) return;
    void queryClient.invalidateQueries({
      queryKey: commentThreadsQueryKey(hostId, {
        epicId,
        artifactType,
        artifactId,
      }),
    });
  };
}

export function useCreateCommentThreadForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const invalidate = useThreadInvalidator();
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.createCommentThread",
    requiredHostMethodVersion: (variables) =>
      variables.anchor === undefined
        ? null
        : {
            method: "epic.createCommentThread",
            version: { major: 1, minor: 2 },
          },
    mapVariables: (
      variables: CreateCommentThreadRequest & {
        artifactType: CommentArtifactKind;
      },
    ) => variables,
    options: {
      onMutate: (variables) => {
        assertCommentWriteAuthorized(variables.epicId, sessionHandle);
        return { hostId: client?.getActiveHostId() ?? null };
      },
      onSuccess: (_data, variables, ctx) => {
        Analytics.getInstance().track(AnalyticsEvent.CommentCreated, {
          has_mention: extractUserMentionIds(variables.content).length > 0,
        });
        invalidate(
          (ctx as MutationContext).hostId,
          variables.epicId,
          variables.artifactType,
          variables.artifactId,
        );
      },
      onError: (error) => {
        commentWriteErrorToast(error, "Couldn't post comment.");
      },
    },
  });
}

export function useReplyToCommentThreadForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const invalidate = useThreadInvalidator();
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.replyToCommentThread",
    mapVariables: (
      variables: ReplyToCommentThreadRequest & {
        artifactType: CommentArtifactKind;
      },
    ) => variables,
    options: {
      onMutate: (variables) => {
        assertCommentWriteAuthorized(variables.epicId, sessionHandle);
        return { hostId: client?.getActiveHostId() ?? null };
      },
      onSuccess: (_data, variables, ctx) => {
        Analytics.getInstance().track(AnalyticsEvent.CommentReplied, {
          has_mention: extractUserMentionIds(variables.content).length > 0,
        });
        invalidate(
          (ctx as MutationContext).hostId,
          variables.epicId,
          variables.artifactType,
          variables.artifactId,
        );
      },
      onError: (error) => {
        commentWriteErrorToast(error, "Couldn't post reply.");
      },
    },
  });
}

export function useEditCommentForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const invalidate = useThreadInvalidator();
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.editComment",
    mapVariables: (
      variables: EditCommentRequest & { artifactType: CommentArtifactKind },
    ) => variables,
    options: {
      onMutate: (variables) => {
        assertCommentWriteAuthorized(variables.epicId, sessionHandle);
        return { hostId: client?.getActiveHostId() ?? null };
      },
      onSuccess: (_data, variables, ctx) => {
        Analytics.getInstance().track(AnalyticsEvent.CommentEdited, null);
        invalidate(
          (ctx as MutationContext).hostId,
          variables.epicId,
          variables.artifactType,
          variables.artifactId,
        );
      },
      onError: (error) => {
        commentWriteErrorToast(error, "Couldn't update comment.");
      },
    },
  });
}

export function useDeleteCommentForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const invalidate = useThreadInvalidator();
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.deleteComment",
    mapVariables: (
      variables: DeleteCommentRequest & { artifactType: CommentArtifactKind },
    ) => variables,
    options: {
      onMutate: (variables) => {
        assertCommentWriteAuthorized(variables.epicId, sessionHandle);
        return { hostId: client?.getActiveHostId() ?? null };
      },
      onSuccess: (_data, variables, ctx) => {
        Analytics.getInstance().track(AnalyticsEvent.CommentDeleted, null);
        invalidate(
          (ctx as MutationContext).hostId,
          variables.epicId,
          variables.artifactType,
          variables.artifactId,
        );
      },
      onError: (error) => {
        commentWriteErrorToast(error, "Couldn't delete comment.");
      },
    },
  });
}

export function useSetCommentThreadResolvedForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const invalidate = useThreadInvalidator();
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.setCommentThreadResolved",
    mapVariables: (
      variables: SetCommentThreadResolvedRequest & {
        artifactType: CommentArtifactKind;
      },
    ) => variables,
    options: {
      onMutate: (variables) => {
        assertCommentWriteAuthorized(variables.epicId, sessionHandle);
        return { hostId: client?.getActiveHostId() ?? null };
      },
      onSuccess: (_data, variables, ctx) => {
        Analytics.getInstance().track(
          variables.resolved
            ? AnalyticsEvent.CommentResolved
            : AnalyticsEvent.CommentReopened,
          null,
        );
        invalidate(
          (ctx as MutationContext).hostId,
          variables.epicId,
          variables.artifactType,
          variables.artifactId,
        );
      },
      onError: (error) => {
        commentWriteErrorToast(error, "Couldn't update thread.");
      },
    },
  });
}

export function useDeleteCommentThreadForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.deleteCommentThread",
    mapVariables: (
      variables: DeleteCommentThreadRequest & {
        artifactType: CommentArtifactKind;
      },
    ) => variables,
    options: {
      onMutate: (variables): DeleteThreadMutationContext => {
        assertCommentWriteAuthorized(variables.epicId, sessionHandle);
        const hostId = client?.getActiveHostId() ?? null;
        const handle =
          sessionHandle ?? getOpenEpicRegistry().peek(variables.epicId);
        const recordScope =
          handle?.epicId === variables.epicId && handle.hostId === hostId
            ? {
                handle,
                bindingVersion: handle.store.getState().bindingVersion,
              }
            : null;
        const queryKey =
          hostId === null
            ? null
            : [
                ...commentThreadsQueryKey(hostId, {
                  epicId: variables.epicId,
                  artifactType: variables.artifactType,
                  artifactId: variables.artifactId,
                }),
                ...commentThreadsBindingKey(
                  sessionHandle,
                  hostId,
                  variables.epicId,
                  sessionHandle?.store.getState().bindingVersion ?? null,
                ),
              ];
        return { queryKey, recordScope };
      },
      onSuccess: async (_data, variables, ctx) => {
        Analytics.getInstance().track(AnalyticsEvent.CommentDeleted, null);
        const { queryKey, recordScope } = ctx;
        recordScope?.handle.store
          .getState()
          .acknowledgeCommentThreadDeletion(
            variables.artifactId,
            variables.threadId,
            recordScope.bindingVersion,
          );
        if (queryKey === null) return;
        // A read may have captured rows before the delete was acknowledged.
        await queryClient.cancelQueries({ queryKey, exact: true });
        queryClient.setQueryData<CommentThreadsRead>(queryKey, (prior) =>
          prior === undefined
            ? prior
            : {
                ...prior,
                threads: prior.threads.filter(
                  (t) => t.threadId !== variables.threadId,
                ),
              },
        );
        void queryClient.invalidateQueries({ queryKey, exact: true });
      },
      onError: (error) => {
        commentWriteErrorToast(error, "Couldn't delete thread.");
      },
    },
  });
}
