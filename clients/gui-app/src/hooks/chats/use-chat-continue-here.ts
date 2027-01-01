import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostAnswersNow } from "@/hooks/chats/use-chat-move-destinations";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutationWithResponseTimeout } from "@/hooks/host/use-host-query";
import { HOST_METHOD_POLL_TABLE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  beginChatLiveMove,
  type NumberedChatStay,
  observeNumberedChatRecord,
  clearChatLiveMoveForOperation,
  completeChatLiveMoveRequest,
  failChatLiveMove,
  isChatLiveMoveSuperseded,
  recordNumberedChatAnswer,
} from "@/lib/chats/chat-live-move-state";
import {
  patchCachedCloudChatOwnerHost,
  replaceMovedChatTabsInEpic,
  resolveCurrentChatOwnerHostId,
} from "@/lib/chats/chat-tab-ownership";
import { makeBoundChatTileRef } from "@/lib/chats/chat-open-tile-ref";
import { transcriptIndexToOpen } from "@/lib/chats/transcript-index-to-open";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import { chatContinueMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import {
  evictStaleNotVisibleChatSessions,
  getChatSessionRegistry,
  reopenFailedMoveChatSessions,
} from "@/lib/registries/chat-session-registry";
import { wakeSandboxOnPickAndReach } from "@/lib/sandboxes/sandbox-wake";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { clearMoveDestinationPick } from "@/stores/worktree/worktree-intent-staging-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

/** The task lists that place a chat under its owning host. */
const TASK_LIST_METHODS = ["epic.listCloudChats", "epic.listTaskHosts"];

/**
 * A refusal the person can do something about:
 *
 * - `not-taken`: the chosen host cannot receive this chat.
 * - `held-by-source`: the chat's record states no kind, so it stays with the
 *   host it is on for as long as that host exists.
 */
export type ChatMoveRefusal = "not-taken" | "held-by-source";

/**
 * Re-reads the task's lists (`methods`, keyed by `taskId` or `epicId`), so
 * the chat is grouped under its new host. Cancels first: `invalidateQueries`
 * joins an initial read still in flight (no data yet), and that read's
 * pre-move answer would land after the move, clear the invalidation and keep
 * the chat under its old host - the lists are not polled. See
 * `useCloudChatPayloadList` for the same rule.
 */
export function invalidateTaskLists(
  queryClient: QueryClient,
  epicId: string,
  methods: ReadonlyArray<string>,
): Promise<void> {
  const filters = {
    predicate: (query: { readonly queryKey: readonly unknown[] }) => {
      const key = query.queryKey;
      const method = methods.find((candidate) =>
        hostQueryKeys.matchesMethodOnAnyHost(key, candidate),
      );
      if (method === undefined) return false;
      const params = key[key[1] === method ? 2 : 3];
      return (
        typeof params === "object" &&
        params !== null &&
        (("taskId" in params && params.taskId === epicId) ||
          ("epicId" in params && params.epicId === epicId))
      );
    },
  };
  return queryClient
    .cancelQueries(filters)
    .then(() => queryClient.invalidateQueries(filters));
}

function shouldReplaceMovedChatTile(
  tile: EpicArtifactRef,
  criteria: {
    readonly chatId: string;
    readonly sourceHostId: string | null;
    readonly ownerHostId: string;
    readonly canReplaceTile: ((tile: EpicArtifactRef) => boolean) | null;
  },
): boolean {
  if (tile.id !== criteria.chatId || tile.hostId === criteria.ownerHostId) {
    return false;
  }
  if (criteria.sourceHostId !== null && tile.hostId !== criteria.sourceHostId) {
    return false;
  }
  return criteria.canReplaceTile === null || criteria.canReplaceTile(tile);
}

/**
 * Swaps matching chat tiles for `chatId` in `epicId`'s task tabs for a fresh
 * instance bound to `ownerHostId`, keeping pane, index, and active state
 * without mutating the old instance's bound host. Pass `sourceHostId` for a
 * single-host Continue Here, or `canReplaceTile` for a task move so staying
 * same-id chats owned by another user stay untouched.
 */
export function replaceMovedChatTabs(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string | null;
  readonly canReplaceTile: ((tile: EpicArtifactRef) => boolean) | null;
  readonly ownerHostId: string;
  readonly nextOwnerUserId: string | null;
  readonly name: string;
}): boolean {
  const {
    epicId,
    chatId,
    sourceHostId,
    canReplaceTile,
    ownerHostId,
    nextOwnerUserId,
    name,
  } = args;
  if (ownerHostId === sourceHostId) return false;
  const state = useEpicCanvasStore.getState();
  let replaced = false;
  for (const tab of Object.values(state.tabsById)) {
    if (tab === undefined || tab.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type !== "chat" ||
          !shouldReplaceMovedChatTile(tile, {
            chatId,
            sourceHostId,
            ownerHostId,
            canReplaceTile,
          })
        ) {
          continue;
        }
        state.replacePublishedChatTileInTab(
          tab.tabId,
          pane.id,
          instanceId,
          makeBoundChatTileRef({
            type: "chat",
            taskId: epicId,
            chatId,
            name,
            hostId: ownerHostId,
            ownerHostId: null,
            ownerUserId: null,
            ownerTag: nextOwnerUserId ?? tile.ownerUserId,
            publicId: tile.publicId,
          }),
        );
        replaced = true;
      }
    }
  }
  return replaced;
}

/** The older refusal of a chat with no stated kind, behind a machine prefix. */
function isKindUnstated(error: HostRpcError): boolean {
  return (
    error.code === "RPC_ERROR" && error.message.startsWith("KIND_UNSTATED:")
  );
}

function movePreview(
  epicId: string,
  chatId: string,
  sourceHostId: string,
  tileInstanceId: string | undefined,
) {
  // An owner's cloud copy is scoped to the pane that opened it.
  const registry = getChatSessionRegistry();
  const tile =
    tileInstanceId === undefined
      ? null
      : registry.peek(epicId, { chatId, tileInstanceId }, sourceHostId);
  const sourceHandle = tile ?? registry.peek(epicId, chatId, sourceHostId);
  if (!sourceHandle) {
    return {
      carriedMessages: null,
      carriedTranscriptWindow: null,
      carriedSettings: null,
    };
  }
  // The rows on screen are carried: those of the view the chat is shown in,
  // or the session's while that view is still loading behind them.
  const shown = transcriptIndexToOpen({
    epicId,
    chatId,
    hostId: sourceHostId,
  });
  const shownState = sourceHandle.transcripts?.storeOf(shown).getState();
  const session = sourceHandle.store.getState();
  const sourceState = shownState?.snapshotLoaded ? shownState : session;
  return {
    // The transcript view beside the session does not own the picker.
    carriedSettings: session.snapshotLoaded
      ? (session.currentComposerSettings ?? session.chat?.settings ?? null)
      : null,
    carriedMessages: sourceState.snapshotLoaded ? sourceState.messages : null,
    carriedTranscriptWindow:
      sourceState.snapshotLoaded && sourceState.transcriptWindow.rowCount > 0
        ? sourceState.transcriptWindow
        : null,
  };
}

export type ChatMoveResult =
  | { kind: "moved" }
  | { kind: "checking"; operationId: string; ownerEpoch: number }
  | { kind: "failed"; reason: string }
  | { kind: "unconfirmed"; reason: string; operationId?: string };

/**
 * Moves a chat to `target` (`chat.continueHere`), keeping its id: `target`
 * asks the chat's host to hand it over and takes the saved copy when nobody
 * answers. Each tile stays bound to its host for life, so an accepted move
 * swaps the old tab for a fresh one on the new host, or opens one.
 *
 * A sleeping `target` is woken first, and the move starts once it answers.
 */
export function useChatMove(args: {
  /** A group move owns the progress display and only swaps existing tabs. */
  readonly onResult?: (result: ChatMoveResult) => void;
  /** Check a queued selection after waking the target, before starting its operation. */
  readonly beforeSend?: (send: (stay: NumberedChatStay | null) => void) => void;
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly sourceTileInstanceId?: string | undefined;
  readonly publicId?: string | null | undefined;
  readonly name: string;
  readonly target: HostScopeOption | null;
  readonly worktreeIntent: WorktreeIntent | undefined;
  /** A refusal's words, for a move whose dialog is gone when it is refused. */
  readonly refusalMessage: (refusal: ChatMoveRefusal) => string;
  readonly onClose: () => void;
}): {
  readonly move: () => void;
  readonly waking: boolean;
  readonly moving: boolean;
  readonly refusal: ChatMoveRefusal | null;
  readonly rejectedFolders: boolean;
} {
  const {
    epicId,
    chatId,
    sourceHostId,
    sourceTileInstanceId,
    publicId: sourcePublicId,
    name,
    target,
    refusalMessage,
    onResult,
    beforeSend,
    onClose,
  } = args;
  const targetHostId = target?.hostId ?? null;
  const targetLabel = target?.name ?? null;
  const namedClient = useHostClientForHostId(targetHostId);
  const targetClient = targetHostId === null ? null : namedClient;
  const { openTile } = useEpicTileNavigation();
  const queryClient = useQueryClient();
  const noun = chatNoun(useChatTitleKind(chatId));
  const [refusal, setRefusal] = useState<ChatMoveRefusal | null>(null);
  const [waking, setWaking] = useState(false);
  const [rejectedHost, setRejectedHost] = useState<string | null>(null);
  // `null` once the dialog is gone, which a move outlives.
  const dialogRef = useRef<{ readonly close: () => void } | null>(null);
  useLayoutEffect(() => {
    dialogRef.current = { close: onClose };
    return () => {
      dialogRef.current = null;
    };
  }, [onClose]);
  const wakeWaitRef = useRef<AbortController | null>(null);
  useEffect(() => () => wakeWaitRef.current?.abort(), []);
  const refuse = (reason: ChatMoveRefusal, operationId: string): void => {
    clearChatLiveMoveForOperation(epicId, chatId, operationId);
    if (onResult) {
      onResult({ kind: "failed", reason: refusalMessage(reason) });
      return;
    }
    if (dialogRef.current === null) toast(refusalMessage(reason));
    else setRefusal(reason);
  };
  const failed = (reason: string) => onResult?.({ kind: "failed", reason });
  const mutation = useHostMutationWithResponseTimeout({
    client: targetClient,
    method: "chat.continueHere",
    signalFor: null,
    responseTimeoutMs: ({ worktreeIntent }) =>
      worktreeIntent?.entries.some((entry) => entry.kind === "worktree")
        ? HOST_METHOD_POLL_TABLE["chat.continueHere"].joinResponseTimeoutMs
        : null,
    mapVariables: (variables: {
      readonly operationId: string;
      readonly press: number;
      readonly worktreeIntent: WorktreeIntent | undefined;
      readonly retry: (() => void) | null;
      readonly publicId: string | null;
    }) => ({
      epicId,
      chatId,
      operationId: variables.operationId,
      force: false,
      ...(variables.worktreeIntent === undefined
        ? {}
        : { worktreeIntent: variables.worktreeIntent }),
    }),
    requiredHostMethodVersion: ({ worktreeIntent }) =>
      worktreeIntent === undefined
        ? null
        : { method: "chat.continueHere", version: { major: 1, minor: 3 } },
    options: {
      mutationKey: chatContinueMutationKeys.continueHere(epicId, chatId),
      // A Give can close the source session before the reply arrives.
      // Mutation-level callbacks survive the source tile unmounting.
      onSuccess: (answer, variables) => {
        if (
          isChatLiveMoveSuperseded(
            epicId,
            chatId,
            variables.operationId,
            variables.press,
          )
        ) {
          failed("Another move started.");
          return;
        }
        if (answer.kind === "refused" && answer.reason !== "already-moved") {
          if (answer.reason === "other-environment") {
            refuse("not-taken", variables.operationId);
            return;
          }
          if (answer.reason === "source-live") {
            refuse("held-by-source", variables.operationId);
            return;
          }
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          if (onResult) {
            onResult({
              kind: "failed",
              reason: `This ${noun} has nothing saved to continue from.`,
            });
            return;
          }
          toast(`This ${noun} has nothing saved to continue from.`);
          dialogRef.current?.close();
          return;
        }
        dialogRef.current?.close();
        // Accepted, ready, or already moved by another press: open the
        // chat where it now belongs.
        const { ownerHostId, ownerUserId, ownerEpoch } = answer;
        // A held record can already have settled this chat while the RPC was out.
        resolveCurrentChatOwnerHostId({
          queryClient,
          epicId,
          chatId,
          staleHostId: sourceHostId,
          ownerUserId,
          publicId: variables.publicId,
        });
        if (
          !recordNumberedChatAnswer({
            epicId,
            chatId,
            operationId: variables.operationId,
            press: variables.press,
            stay: { ownerHostId, ownerUserId, ownerEpoch },
            confirmed: answer.kind !== "accepted",
          })
        ) {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          onResult?.({
            kind: "unconfirmed",
            reason: "Couldn’t confirm the move.",
          });
          return;
        }
        evictStaleNotVisibleChatSessions(epicId, chatId, ownerHostId);
        reopenFailedMoveChatSessions(epicId, chatId, ownerHostId);
        completeChatLiveMoveRequest({
          epicId,
          chatId,
          operationId: variables.operationId,
          sourceHostId,
          ownerHostId,
          targetLabel: ownerHostId === targetHostId ? targetLabel : null,
        });
        patchCachedCloudChatOwnerHost({
          queryClient,
          epicId,
          chatId,
          sourceHostId,
          ownerHostId,
        });
        void invalidateTaskLists(queryClient, epicId, TASK_LIST_METHODS);
        const replaced = replaceMovedChatTabsInEpic({
          epicId,
          chatId,
          publicId: variables.publicId,
          sourceHostId,
          ownerHostId,
          ownerUserId,
          name,
        });
        if (onResult) {
          if (ownerHostId !== targetHostId)
            onResult({ kind: "failed", reason: "The chat moved elsewhere." });
          else
            onResult(
              answer.kind === "accepted"
                ? {
                    kind: "checking",
                    operationId: variables.operationId,
                    ownerEpoch,
                  }
                : { kind: "moved" },
            );
          return;
        }
        if (replaced) return;
        openTile(
          {
            node: makeBoundChatTileRef({
              taskId: epicId,
              chatId,
              publicId: variables.publicId,
              type: "chat",
              name,
              hostId: ownerHostId,
              ownerHostId,
              ownerUserId,
              ownerTag: ownerUserId,
            }),
            target: { epicId },
            gesture: "explicit",
            modifiers: null,
            placement: null,
            // Dedupe is per host so a second press focuses the destination tab
            // when the source tab was already closed before the move answered.
            dedupe: true,
            source: "direct_ui",
          },
          "user",
        );
      },
      onError: (error, variables) => {
        if (
          isChatLiveMoveSuperseded(
            epicId,
            chatId,
            variables.operationId,
            variables.press,
          )
        ) {
          failed("Another move started.");
          return;
        }
        if (
          error.code === "E_INVALID_ARGUMENT" &&
          variables.worktreeIntent !== undefined &&
          dialogRef.current !== null
        ) {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          onResult?.({
            kind: "failed",
            reason: "A folder or worktree is unavailable.",
          });
          setRejectedHost(targetHostId);
          return;
        }
        if (isUnservedMethodCode(error.code)) {
          refuse("not-taken", variables.operationId);
          return;
        }
        if (isKindUnstated(error)) {
          refuse("held-by-source", variables.operationId);
          return;
        }
        let inlineErrorMessage: string | null = null;
        // The target refuses before the chat moves when its store cannot keep
        // the chat's kind or thread: the chat stays where it was.
        if (error.code === "CHAT_STORE_FEATURE_UNAVAILABLE") {
          inlineErrorMessage = `This computer can't take this ${noun} yet.`;
          toast(`This ${noun} can't continue here yet.`);
        } else if (error.code === "TASK_UPDATING") {
          inlineErrorMessage = TASK_UPDATING_MESSAGE;
          toast(TASK_UPDATING_MESSAGE);
        } else {
          toastFromHostError(error, `Couldn't continue this ${noun} here.`);
        }
        onResult?.(
          inlineErrorMessage === null
            ? {
                kind: "unconfirmed",
                operationId: variables.operationId,
                reason: "Couldn’t reach the new computer or confirm the move.",
              }
            : { kind: "failed", reason: inlineErrorMessage },
        );
        failChatLiveMove({
          epicId,
          chatId,
          operationId: variables.operationId,
          sourceHostId,
          targetHostId: targetHostId ?? sourceHostId,
          targetLabel,
          errorMessage: inlineErrorMessage,
          retry: variables.retry,
        });
        dialogRef.current?.close();
      },
    },
  });
  const { mutate, isPending } = mutation;
  const start = useCallback(
    function sendMove(sourceStay: NumberedChatStay | null) {
      if (targetHostId === null) return;
      // After a reload the task may still list the destination as owner
      // from an earlier stay. The move starts from the tab's bound host.
      clearMoveDestinationPick({ epicId, chatId, targetHostId });
      evictStaleNotVisibleChatSessions(epicId, chatId, targetHostId);
      // An id is sent once: a press after a lost answer is a new request.
      const operationId = crypto.randomUUID();
      const retry = onResult ? null : () => sendMove(null);
      const press = beginChatLiveMove({
        epicId,
        chatId,
        operationId,
        sourceHostId,
        targetHostId,
        targetLabel,
        ...movePreview(epicId, chatId, sourceHostId, sourceTileInstanceId),
        retry,
      });
      if (sourceStay) observeNumberedChatRecord(epicId, chatId, sourceStay);
      else if (!onResult)
        resolveCurrentChatOwnerHostId({
          queryClient,
          epicId,
          chatId,
          staleHostId: sourceHostId,
          ownerUserId: undefined,
          publicId: sourcePublicId,
        });
      setRejectedHost(null);
      mutate({
        operationId,
        press,
        publicId: sourcePublicId ?? null,
        worktreeIntent: args.worktreeIntent,
        retry,
      });
    },
    [
      args.worktreeIntent,
      onResult,
      chatId,
      epicId,
      mutate,
      queryClient,
      sourceHostId,
      sourcePublicId,
      sourceTileInstanceId,
      targetHostId,
      targetLabel,
    ],
  );
  const currentTarget = useRef(targetHostId);
  useLayoutEffect(() => {
    currentTarget.current = targetHostId;
  }, [targetHostId]);
  const move = useCallback(() => {
    if (target === null) return;
    const send = () => {
      if (beforeSend) beforeSend(start);
      else start(null);
    };
    if (hostAnswersNow(target)) {
      send();
      return;
    }
    const wait = new AbortController();
    wakeWaitRef.current = wait;
    setWaking(true);
    void wakeSandboxOnPickAndReach(target, wait.signal).then((reached) => {
      if (wait.signal.aborted) return;
      setWaking(false);
      if (reached && currentTarget.current === target.hostId) send();
      else
        onResult?.({ kind: "failed", reason: "Couldn’t wake the computer." });
    });
  }, [start, target, onResult, beforeSend]);
  return {
    move,
    waking,
    moving: isPending,
    refusal,
    rejectedFolders: rejectedHost !== null && rejectedHost === targetHostId,
  };
}
