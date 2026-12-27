import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostAnswersNow } from "@/hooks/chats/use-chat-move-destinations";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  beginChatLiveMove,
  clearChatLiveMoveForOperation,
  completeChatLiveMoveRequest,
  failChatLiveMove,
  isChatLiveMoveSuperseded,
} from "@/lib/chats/chat-live-move-state";
import {
  patchCachedCloudChatOwnerHost,
  replaceMovedChatTabsInEpic,
} from "@/lib/chats/chat-tab-ownership";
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
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
} from "@/stores/epics/canvas/types";
import { chatRecordWatermarkRank } from "@/stores/epics/open-epic/chat-record-head";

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
): void {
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
  void queryClient
    .cancelQueries(filters)
    .then(() => queryClient.invalidateQueries(filters));
}

function makeReplacedChatTileRef(input: {
  readonly chatId: string;
  readonly name: string;
  readonly ownerHostId: string;
  readonly ownerUserId: string | undefined;
}): EpicArtifactRef {
  const replacement = makeOpenableNodeRef({
    id: input.chatId,
    instanceId: crypto.randomUUID(),
    type: "chat",
    name: input.name,
    hostId: input.ownerHostId,
  });
  return input.ownerUserId === undefined
    ? replacement
    : { ...replacement, ownerUserId: input.ownerUserId };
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
        state.replaceTileInTab(
          tab.tabId,
          pane.id,
          instanceId,
          makeReplacedChatTileRef({
            chatId,
            name,
            ownerHostId,
            ownerUserId: nextOwnerUserId ?? tile.ownerUserId,
          }),
        );
        replaced = true;
      }
    }
  }
  return replaced;
}

/** The transfer number the task's record states for a chat on `hostId`, 0 for none. */
function recordedTransfer(
  epicId: string,
  chat: {
    readonly chatId: string;
    readonly ownerUserId: string;
    readonly hostId: string;
  },
): number {
  const session = getOpenEpicRegistry().peek(epicId);
  const refs = session?.store.getState().chatRecordRefs.byKey ?? {};
  const ref = Object.values(refs).find(
    (record) =>
      record.chatId === chat.chatId &&
      record.ownerUserId === chat.ownerUserId &&
      record.hostId === chat.hostId,
  );
  return ref === undefined
    ? 0
    : Math.max(0, chatRecordWatermarkRank(ref.ownerEpoch));
}

/** The older refusal of a chat with no stated kind, behind a machine prefix. */
function isKindUnstated(error: HostRpcError): boolean {
  return (
    error.code === "RPC_ERROR" && error.message.startsWith("KIND_UNSTATED:")
  );
}

/**
 * Moves a chat to `target` (`chat.continueHere`), keeping its id: `target`
 * asks the chat's host to hand it over and takes the saved copy when nobody
 * answers. Each tile stays bound to its host for life, so an accepted move
 * swaps the old tab for a fresh one on the new host, or opens one.
 *
 * A sleeping `target` is woken first, and the move starts once it answers.
 */
export function useChatMove(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  /** Whose chat it is, as `target` was offered for. */
  readonly ownerUserId: string | null;
  readonly name: string;
  readonly target: HostScopeOption | null;
  /** A refusal's words, for a move whose dialog is gone when it is refused. */
  readonly refusalMessage: (refusal: ChatMoveRefusal) => string;
  readonly onClose: () => void;
}): {
  readonly move: () => void;
  readonly waking: boolean;
  readonly moving: boolean;
  readonly refusal: ChatMoveRefusal | null;
} {
  const {
    epicId,
    chatId,
    sourceHostId,
    ownerUserId,
    name,
    target,
    refusalMessage,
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
  const startRef = useRef<(() => void) | null>(null);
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
    if (dialogRef.current === null) toast(refusalMessage(reason));
    else setRefusal(reason);
  };
  const mutation = useHostMutation({
    client: targetClient,
    method: "chat.continueHere",
    mapVariables: (variables: {
      readonly operationId: string;
      readonly ownerUserId: string;
      readonly sourceTransfer: number;
    }) => ({
      epicId,
      chatId,
      operationId: variables.operationId,
      force: false,
    }),
    options: {
      mutationKey: chatContinueMutationKeys.continueHere(epicId, chatId),
      // A Give can close the source session before the reply arrives.
      // Mutation-level callbacks survive the source tile unmounting.
      onSuccess: (answer, variables) => {
        if (isChatLiveMoveSuperseded(epicId, chatId, variables.operationId)) {
          return;
        }
        if (answer.kind === "refused") {
          if (answer.reason === "other-environment") {
            refuse("not-taken", variables.operationId);
            return;
          }
          if (answer.reason === "source-live") {
            refuse("held-by-source", variables.operationId);
            return;
          }
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          if (answer.reason === "never-published") {
            toast(`This ${noun} has nothing saved to continue from.`);
            dialogRef.current?.close();
            return;
          }
        }
        dialogRef.current?.close();
        // Accepted, ready, or already moved by another press: open the
        // chat where it now belongs.
        const ownerHostId = answer.ownerHostId;
        if (ownerHostId === null) {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          return;
        }
        evictStaleNotVisibleChatSessions(epicId, chatId, ownerHostId);
        reopenFailedMoveChatSessions(epicId, chatId, ownerHostId);
        completeChatLiveMoveRequest({
          epicId,
          chatId,
          ownerUserId: variables.ownerUserId,
          sourceTransfer: variables.sourceTransfer,
          operationId: variables.operationId,
          sourceHostId,
          ownerHostId,
          targetLabel: ownerHostId === targetHostId ? targetLabel : null,
        });
        patchCachedCloudChatOwnerHost({
          queryClient,
          epicId,
          chatId,
          ownerUserId: variables.ownerUserId,
          sourceHostId,
          ownerHostId,
        });
        invalidateTaskLists(queryClient, epicId, TASK_LIST_METHODS);
        if (
          replaceMovedChatTabsInEpic({
            epicId,
            chatId,
            sourceHostId,
            ownerHostId,
            ownerUserId: variables.ownerUserId,
            name,
          })
        ) {
          return;
        }
        openTile(
          {
            node: {
              id: chatId,
              instanceId: crypto.randomUUID(),
              type: "chat",
              name,
              hostId: ownerHostId,
            },
            chatOwnerUserId: variables.ownerUserId,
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
        if (isChatLiveMoveSuperseded(epicId, chatId, variables.operationId)) {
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
        failChatLiveMove({
          epicId,
          chatId,
          ownerUserId: variables.ownerUserId,
          operationId: variables.operationId,
          sourceHostId,
          targetHostId: targetHostId ?? sourceHostId,
          targetLabel,
          errorMessage: inlineErrorMessage,
          retry: startRef.current,
        });
        dialogRef.current?.close();
      },
    },
  });
  const { mutate, isPending } = mutation;
  const start = useCallback(() => {
    if (targetHostId === null || ownerUserId === null) return;
    evictStaleNotVisibleChatSessions(epicId, chatId, targetHostId);
    // One id per press: the mutation's own retry (and a lost answer) reuses
    // it, so the server moves the chat at most once for this press.
    const operationId = crypto.randomUUID();
    const sourceHandle = getChatSessionRegistry().peek(
      epicId,
      chatId,
      sourceHostId,
    );
    // The rows on screen are carried: those of the view the chat is shown in,
    // or the session's while that view is still loading behind them.
    const shown = transcriptIndexToOpen({
      epicId,
      chatId,
      hostId: sourceHostId,
    });
    const shownState =
      sourceHandle?.transcripts?.storeOf(shown).getState() ?? null;
    const sourceState =
      shownState?.snapshotLoaded === true
        ? shownState
        : (sourceHandle?.store.getState() ?? null);
    // Read before the move: by its answer the source's record can be gone.
    const sourceTransfer = recordedTransfer(epicId, {
      chatId,
      ownerUserId,
      hostId: sourceHostId,
    });
    beginChatLiveMove({
      epicId,
      chatId,
      ownerUserId,
      operationId,
      sourceHostId,
      targetHostId,
      targetLabel,
      carriedMessages:
        sourceState?.snapshotLoaded === true ? sourceState.messages : null,
      carriedTranscriptWindow:
        sourceState?.snapshotLoaded === true &&
        sourceState.transcriptWindow.rowCount > 0
          ? sourceState.transcriptWindow
          : null,
      retry: () => startRef.current?.(),
    });
    mutate({ operationId, ownerUserId, sourceTransfer });
  }, [
    chatId,
    epicId,
    mutate,
    ownerUserId,
    sourceHostId,
    targetHostId,
    targetLabel,
  ]);
  useLayoutEffect(() => {
    startRef.current = start;
  }, [start]);
  const move = useCallback(() => {
    if (target === null) return;
    if (hostAnswersNow(target)) {
      start();
      return;
    }
    const wait = new AbortController();
    wakeWaitRef.current = wait;
    setWaking(true);
    void wakeSandboxOnPickAndReach(target, wait.signal).then((reached) => {
      if (wait.signal.aborted) return;
      setWaking(false);
      // The latest press: the row was read again while the host woke.
      if (reached) startRef.current?.();
    });
  }, [start, target]);
  return { move, waking, moving: isPending, refusal };
}
