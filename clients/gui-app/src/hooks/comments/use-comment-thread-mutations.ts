import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  commentOriginOf,
  commentOriginStands,
} from "@/lib/comments/comment-write-origin";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import type { CommentWriteTarget } from "./use-comment-target-stands";
import type {
  CommentAnchor,
  CreateCommentThreadRequest,
  ReplyToCommentThreadRequest,
  EditCommentRequest,
  DeleteCommentRequest,
  SetCommentThreadResolvedRequest,
  DeleteCommentThreadRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { extractUserMentionIds } from "@traycer/protocol/notifications/comment-notification-utils";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRequestAbortedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import {
  markThreadWriteHeldAtDispatch,
  threadWriteTargetStands,
  threadWriteWasHeldAtDispatch,
} from "@/lib/comments/thread-comment-standing";
import { writeKeyForVariables } from "@/lib/host/write-retry-keys";
import {
  commentThreadsBindingKey,
  commentThreadsQueryKey,
  type CommentThreadsRead,
} from "./use-epic-comment-threads";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { isLocalHomedEpicHandle } from "@/lib/epic-selectors";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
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

export const COMMENT_EDIT_FAILED = "Couldn't update comment.";

const UNVERIFIED_COMMENT_TOAST =
  "Your sign-in couldn't be confirmed, so comment changes are paused.";

export function mayWriteComments(handle: OpenEpicStoreHandle | null): boolean {
  // The local-home exemption, read LIVE at dispatch from the epic session's
  // current-then-retained durability statement - the selection
  // `useEpicCommentRoomAvailability` rendered the control from, so a
  // reconnect beat that clears the cycle's status cannot refuse a write the
  // surface is still offering. The surrounding session tree's handle first
  // (every comment surface mounts inside one), the registered session
  // otherwise - the same seam `useRegisteredEpicLocalHome` reads. An epic
  // with neither is not provably local and reads as cloud.
  return (
    authorizesCloudCapability(useAuthStore.getState().status) ||
    isLocalHomedEpicHandle(handle)
  );
}

/**
 * Mutation hooks for the host comment-thread RPC surface.
 *
 * After every successful mutation the cached
 * `epic.listCommentThreads` query for the targeted artifact is invalidated,
 * so the sidebar + decoration plugin re-render against the host's
 * authoritative thread snapshot. The hooks change no list themselves: what a
 * thread shows before its list has a write is the caller's
 * (`lib/comments/pending-comment-sender.ts` for a new comment,
 * `lib/comments/pending-thread-changes.ts` for a reply, an edit or a resolve).
 *
 * Each mutation captures the serving peer and viewer in `onMutate` so its
 * response updates the cache entry for that request.
 *
 * Each write carries a retry key (`lib/host/write-retry-keys.ts`), so a write
 * whose answer was lost is applied once. A create, reply or delete sent from
 * here keeps its key while unanswered, so the person's Retry is applied once
 * too; an edit or a resolve sets a value, and each press of it is its own
 * write. A create that carries its own ids is not sent from here: its ids make
 * it apply once, and `lib/comments/pending-comment-sender.ts` gives each of
 * its sends a new key.
 *
 * Every hook here takes its `client` from the caller and there is no app-wide
 * wrapper: both mount contexts are Epic-scoped (the collab tile's floating
 * draft, the Epic sidebar's thread cards). An app-wide read wrote the comment
 * to whichever host the app was pointed at, and then invalidated THAT host's
 * cache key - so the surface the user was looking at never refreshed (D15).
 */
interface MutationContext {
  readonly hostId: string | null;
  readonly viewerUserId: string;
  readonly finishPoolWrite: (() => void) | null;
  /** Lets go of the target, kept answered while the write is out. */
  readonly releaseTarget: (() => void) | null;
}

interface DeleteThreadMutationContext extends MutationContext {
  readonly queryKey: readonly unknown[] | null;
  readonly recordScope: {
    readonly handle: OpenEpicStoreHandle;
    readonly bindingVersion: number;
  } | null;
}

interface CommentThreadsReader {
  readonly hostId: string | null;
  readonly viewerUserId: string;
}

export function invalidateCommentThreads(
  queryClient: QueryClient,
  { hostId, viewerUserId }: CommentThreadsReader,
  { epicId, artifactType, artifactId }: CommentWriteTarget,
  exact: boolean,
): Promise<void> {
  if (hostId === null) return Promise.resolve();
  const handle = exact ? getOpenEpicRegistry().peek(epicId) : null;
  const scope = {
    exact,
    queryKey: [
      ...commentThreadsQueryKey(
        hostId,
        { epicId, artifactType, artifactId },
        viewerUserId,
      ),
      ...(exact
        ? commentThreadsBindingKey(
            handle,
            hostId,
            epicId,
            handle?.store.getState().bindingVersion ?? null,
          )
        : []),
    ],
  };
  // A successor's first fetch can still be in flight from before the write.
  // Cancel it so invalidation starts a fresh read instead of joining it.
  if (exact || hostId === POOL_HOST_ID)
    void queryClient.cancelQueries(scope, { revert: true });
  return queryClient.invalidateQueries(scope);
}

/** Tells a session served by Traycer cloud that a comment write is out. */
export function beginPoolCommentWrite(
  handle: OpenEpicStoreHandle | null,
  hostId: string | null,
  epicId: string,
): (() => void) | null {
  return hostId === POOL_HOST_ID &&
    handle?.hostId === POOL_HOST_ID &&
    handle.epicId === epicId
    ? handle.store.getState().beginPoolCommentWrite()
    : null;
}

function useThreadInvalidator() {
  const queryClient = useQueryClient();
  return (
    reader: CommentThreadsReader,
    variables: CommentWriteTarget,
    exact: boolean,
  ): void =>
    void invalidateCommentThreads(queryClient, reader, variables, exact);
}

/**
 * No `ids` and no anchor `insert`: a host below 1.4 drops them in silence and
 * saves the rest, under other ids or on an element id its page doesn't have.
 */
export interface CreateCommentThreadVariables extends Omit<
  CreateCommentThreadRequest,
  "ids" | "anchor"
> {
  readonly artifactType: CommentArtifactKind;
  readonly anchor?: CommentAnchor;
  readonly onUnknownOutcome?: () => void;
  readonly writeKey?: string;
}

// Standing can return between a guard's refusal and the mutation's onError.
const refusedCommentDispatches = new WeakSet<CommentWriteTarget>();

function useCommentWriteLifecycle(
  client: HostClient<HostRpcRegistry> | null,
  fallback: string,
) {
  const invalidate = useThreadInvalidator();
  const sessionHandle = useMaybeOpenEpicHandle();
  const handleOf = ({ epicId }: CommentWriteTarget) =>
    sessionHandle ?? getOpenEpicRegistry().peek(epicId);
  const originOf = (variables: CommentWriteTarget) =>
    commentOriginOf(variables, handleOf(variables));
  /** Whether the write may leave: in its own session, on a target that stands. */
  const maySend = (variables: CommentWriteTarget): boolean =>
    commentOriginStands(originOf(variables)) &&
    threadWriteTargetStands(handleOf(variables), variables);
  const guardDispatch = (variables: CommentWriteTarget): boolean => {
    if (markThreadWriteHeldAtDispatch(variables)) return false;
    if (maySend(variables)) return true;
    refusedCommentDispatches.add(variables);
    return false;
  };
  return {
    invalidate,
    // Read as the request leaves each queue and retry, so a write pressed on
    // an artifact the index has withdrawn since, or in a session of the task
    // that has ended, is not sent.
    dispatchSignalFor: (
      variables: CommentWriteTarget,
    ): AbortSignal | undefined => {
      const origin = originOf(variables);
      return handleOf(variables) === null && origin.handle === null
        ? undefined
        : guardHostDispatch(new AbortController().signal, () =>
            guardDispatch(variables),
          );
    },
    onMutate: (variables: CommentWriteTarget): MutationContext => {
      const handle = handleOf(variables);
      originOf(variables);
      if (!mayWriteComments(handle))
        throw new Error(COMMENT_WRITE_UNAUTHORIZED_MESSAGE);
      const hostId = client?.getActiveHostId() ?? null;
      return {
        hostId,
        viewerUserId: useAuthStore.getState().contextMetadata?.userId ?? "",
        finishPoolWrite: beginPoolCommentWrite(
          handle,
          hostId,
          variables.epicId,
        ),
        releaseTarget: handle?.holdArtifactRecord(variables.artifactId) ?? null,
      };
    },
    onSettled: (
      _data: unknown,
      _error: unknown,
      _variables: CommentWriteTarget,
      ctx: MutationContext | undefined,
    ): void => ctx?.releaseTarget?.(),
    onError: (
      error: HostRpcError,
      variables: CommentWriteTarget,
      ctx: MutationContext | undefined,
    ): boolean => {
      ctx?.finishPoolWrite?.();
      const refusedAtDispatch = refusedCommentDispatches.delete(variables);
      if (
        ctx?.hostId === POOL_HOST_ID &&
        hostWriteFailureOutcome(error, ctx.hostId) === "unknown"
      ) {
        invalidate(ctx, variables, false);
        toastIndeterminateHostWrite();
        return true;
      }
      if (error.message === COMMENT_WRITE_UNAUTHORIZED_MESSAGE) {
        toast.error(UNVERIFIED_COMMENT_TOAST);
      } else if (
        error instanceof HostRequestAbortedError &&
        (refusedAtDispatch ||
          !maySend(variables) ||
          threadWriteWasHeldAtDispatch(variables))
      ) {
        // An abort is otherwise silent, as it follows something the person did.
        if (error.mayHaveDispatched) toastIndeterminateHostWrite();
        else if (
          !threadWriteWasHeldAtDispatch(variables) ||
          !commentOriginStands(originOf(variables))
        )
          toast.error(fallback);
      } else {
        toastFromHostError(error, fallback);
      }
      return false;
    },
  };
}

function currentCommentReaderAfterHandover(
  epicId: string,
  writer: MutationContext,
): MutationContext | null {
  // Read at settlement. The writer's captured options may outlive its pane.
  const viewerUserId = useAuthStore.getState().contextMetadata?.userId ?? "";
  if (writer.hostId === null || viewerUserId !== writer.viewerUserId)
    return null;
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const hostId =
    getEpicSessionHandleHostClient(handle)?.getActiveHostId() ?? null;
  return hostId === null || hostId === writer.hostId
    ? null
    : { hostId, viewerUserId, finishPoolWrite: null, releaseTarget: null };
}

export function useCreateCommentThreadForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const { invalidate, dispatchSignalFor, ...lifecycle } =
    useCommentWriteLifecycle(client, "Couldn't post comment.");
  return useHostMutation({
    client,
    method: "epic.createCommentThread",
    dispatchSignalFor,
    idempotencyKey: (variables) =>
      variables.writeKey ?? writeKeyForVariables(variables),
    requiredHostMethodVersion: (variables) =>
      variables.anchor === undefined
        ? null
        : {
            method: "epic.createCommentThread",
            version: {
              major: 1,
              minor: variables.anchor.kind === "canvas-point" ? 3 : 2,
            },
          },
    mapVariables: ({
      onUnknownOutcome: _onUnknownOutcome,
      writeKey: _writeKey,
      ...request
    }: CreateCommentThreadVariables) => request,
    options: {
      ...lifecycle,
      onError: (error, variables, ctx) => {
        if (lifecycle.onError(error, variables, ctx)) {
          variables.onUnknownOutcome?.();
        }
      },
      onSuccess: (_data, variables, ctx) => {
        ctx.finishPoolWrite?.();
        Analytics.getInstance().track(AnalyticsEvent.CommentCreated, {
          has_mention: extractUserMentionIds(variables.content).length > 0,
          press_to_pin_ms: null,
          press_to_saved_ms: null,
        });
        invalidate(ctx, variables, false);
        // The successor may have read before this confirmed write landed.
        const reader = currentCommentReaderAfterHandover(variables.epicId, ctx);
        if (reader !== null) {
          invalidate(reader, variables, true);
        }
      },
    },
  });
}

export type ReplyCommentVariables = ReplyToCommentThreadRequest & {
  artifactType: CommentArtifactKind;
};

export function useReplyToCommentThreadForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const { invalidate, dispatchSignalFor, ...lifecycle } =
    useCommentWriteLifecycle(client, "Couldn't post reply.");
  return useHostMutation({
    client,
    method: "epic.replyToCommentThread",
    dispatchSignalFor,
    idempotencyKey: writeKeyForVariables,
    mapVariables: (variables: ReplyCommentVariables) => variables,
    options: {
      ...lifecycle,
      onSuccess: (_data, variables, ctx) => {
        ctx.finishPoolWrite?.();
        Analytics.getInstance().track(AnalyticsEvent.CommentReplied, {
          has_mention: extractUserMentionIds(variables.content).length > 0,
        });
        invalidate(ctx, variables, false);
      },
    },
  });
}

export type EditCommentVariables = EditCommentRequest & {
  artifactType: CommentArtifactKind;
};

export function useEditCommentForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const { invalidate, dispatchSignalFor, ...lifecycle } =
    useCommentWriteLifecycle(client, COMMENT_EDIT_FAILED);
  return useHostMutation({
    client,
    method: "epic.editComment",
    dispatchSignalFor,
    idempotencyKey: writeKeyForVariables,
    mapVariables: (variables: EditCommentVariables) => variables,
    options: {
      ...lifecycle,
      onSuccess: (_data, variables, ctx) => {
        ctx.finishPoolWrite?.();
        Analytics.getInstance().track(AnalyticsEvent.CommentEdited, null);
        invalidate(ctx, variables, false);
      },
    },
  });
}

export function useDeleteCommentForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const { invalidate, dispatchSignalFor, ...lifecycle } =
    useCommentWriteLifecycle(client, "Couldn't delete comment.");
  return useHostMutation({
    client,
    method: "epic.deleteComment",
    dispatchSignalFor,
    idempotencyKey: writeKeyForVariables,
    mapVariables: (
      variables: DeleteCommentRequest & { artifactType: CommentArtifactKind },
    ) => variables,
    options: {
      ...lifecycle,
      onSuccess: (_data, variables, ctx) => {
        ctx.finishPoolWrite?.();
        Analytics.getInstance().track(AnalyticsEvent.CommentDeleted, null);
        invalidate(ctx, variables, false);
      },
    },
  });
}

export type ResolveCommentThreadVariables = SetCommentThreadResolvedRequest & {
  artifactType: CommentArtifactKind;
};

export function useSetCommentThreadResolvedForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const { invalidate, dispatchSignalFor, ...lifecycle } =
    useCommentWriteLifecycle(client, "Couldn't update thread.");
  return useHostMutation({
    client,
    method: "epic.setCommentThreadResolved",
    dispatchSignalFor,
    idempotencyKey: writeKeyForVariables,
    mapVariables: (variables: ResolveCommentThreadVariables) => variables,
    options: {
      ...lifecycle,
      onSuccess: (_data, variables, ctx) => {
        ctx.finishPoolWrite?.();
        Analytics.getInstance().track(
          variables.resolved
            ? AnalyticsEvent.CommentResolved
            : AnalyticsEvent.CommentReopened,
          null,
        );
        invalidate(ctx, variables, false);
      },
    },
  });
}

export function useDeleteCommentThreadForClient(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  const { onMutate, dispatchSignalFor, ...lifecycle } =
    useCommentWriteLifecycle(client, "Couldn't delete thread.");
  const sessionHandle = useMaybeOpenEpicHandle();
  return useHostMutation({
    client,
    method: "epic.deleteCommentThread",
    dispatchSignalFor,
    idempotencyKey: writeKeyForVariables,
    mapVariables: (
      variables: DeleteCommentThreadRequest & {
        artifactType: CommentArtifactKind;
      },
    ) => variables,
    options: {
      ...lifecycle,
      onMutate: (variables): DeleteThreadMutationContext => {
        const context = onMutate(variables);
        const { hostId, viewerUserId } = context;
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
                ...commentThreadsQueryKey(
                  hostId,
                  {
                    epicId: variables.epicId,
                    artifactType: variables.artifactType,
                    artifactId: variables.artifactId,
                  },
                  viewerUserId,
                ),
                ...commentThreadsBindingKey(
                  sessionHandle,
                  hostId,
                  variables.epicId,
                  sessionHandle?.store.getState().bindingVersion ?? null,
                ),
              ];
        return { ...context, queryKey, recordScope };
      },
      onSuccess: async (_data, variables, ctx) => {
        ctx.finishPoolWrite?.();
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
    },
  });
}
