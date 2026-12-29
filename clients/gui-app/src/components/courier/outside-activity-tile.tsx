import {
  type TranscriptQueueState,
  heldPromptActions,
  transcriptQueue,
  transcriptPendingRows,
  transcriptSendSource,
} from "@/components/chat/transcript-queue";
import {
  isWaitingServiceMessage,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import { HeldSendContext } from "@/components/chat/waiting-send-context";
import { useChatActions } from "@/hooks/chats/use-chat-actions";
import { queueItemsInFlight } from "@/stores/chats/queue-edit-custody";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  courierRowView,
  useChatDrawing,
} from "@/components/chat/use-chat-drawing";
import {
  usePaintedChatRows,
  useJudgingApprovalIds,
} from "@/components/chat/use-painted-chat-rows";
import { oldHistoryCut } from "@/lib/chat/old-history-cut";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  ChatHostContext,
  ChatOwnerContext,
  ChatTranscriptProvider,
} from "@/components/chat/chat-transcript-context";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  chatMoveActiveHere,
  chatTileCanAct,
  chatProposalRights,
  liveBotProposalOwner,
  sessionLetsAct,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { useChatTileAttachmentScope } from "@/hooks/chats/use-chat-tile-attachment-scope";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import { useChatLiveMove } from "@/lib/chats/chat-live-move-state";
import { useChatLiveTransferCatchingUp } from "@/lib/chats/chat-serving-witness";
import { useChatPeer } from "@/lib/chats/chat-peer-state";
import { isEditableRole } from "@/lib/epic-permissions";
import { useChatById, useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  useChatTileSessionBinding,
  type AcquiredChatSessionBinding,
} from "@/lib/registries/chat-session-registry";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  isWindowedTranscript,
  withdrawnMessageDeliveryId,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import {
  recordProjection,
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  transcriptListRows,
  transcriptRowsForView,
} from "@/stores/chats/transcript-list-rows";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OutsideActivityTileRef } from "@/stores/epics/canvas/types";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { useActivityGroupStoreFromContext } from "@/stores/chats/activity-group-open-store-context";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import {
  type ActivityLine,
  activityTabOrdinals,
  activityTabWaiting,
} from "./outside-activity";
import { useFoldedOutsideRows } from "./use-folded-outside-rows";
import { useFocusedLiveMessage } from "./use-focused-live-message";
import { ChatSessionHandleContext } from "./chat-history-fact";
import { CourierChatScopeContext } from "./courier-chat-scope";
import { useCourierChatScopeValue } from "./use-courier-chat-scope";
import { CourierSkinContext } from "./courier-skin-context";
import { useDrawnOldHistory } from "./use-courier-chat";
import {
  activityTabLine,
  activitySiblings,
  useVisibleActivityLine,
} from "./outside-activity-tab";
import { ActivityGone, OutsideActivityView } from "./outside-activity-view";
import { useChatExchangePeers } from "./use-courier-exchange-peers";

const EMPTY_WINDOWS: RenderedMessagesInput["setupCardWindows"] = [];

interface TileProps {
  readonly node: OutsideActivityTileRef;
  readonly epicId: string;
  readonly viewTabId: string;
}

export function OutsideActivityTile(props: TileProps): ReactNode {
  const { node, epicId } = props;
  const { chatId, ownerUserId, instanceId } = node;
  const hostId = useTabHostId();
  const peer = useChatPeer({ epicId, chatId, hostId });
  const ownerPoolState = ownerUserId === undefined ? "legacy" : peer.state;
  const { binding, hostCannotOpen } = useChatTileSessionBinding(
    chatId,
    hostId,
    {
      enabled: epicId === node.epicId,
      instanceId,
      ownerUserId: ownerPoolState === "legacy" ? undefined : ownerUserId,
      ownerPoolState,
    },
  );
  if (hostCannotOpen || epicId !== node.epicId) return <ActivityGone />;
  if (binding === null) return <ActivityLoading />;
  return (
    <ChatSessionHandleContext value={binding.handle}>
      <ActivitySession {...props} binding={binding} hostId={hostId} />
    </ChatSessionHandleContext>
  );
}

function ActivityLoading(): ReactNode {
  return (
    <p role="status" className="p-4 text-ui-sm text-muted-foreground">
      Loading activity…
    </p>
  );
}

function selectTranscript(
  s: ChatSessionState,
): Omit<
  RenderedMessagesInput,
  "epicId" | "ownerId" | "ownerKind" | "viewTabId" | "pendingUserMessages"
> {
  return {
    messages: s.messages,
    events: s.events,
    rowContext: s.transcriptRowContext,
    setupCardWindows: s.transcriptDerived?.setupCardWindows ?? EMPTY_WINDOWS,
    pendingTurn: s.pendingTurn ?? null,
    withdrawnMessageId: withdrawnMessageDeliveryId(s.messageDelivery),
    liveAssistantMessage: s.liveAssistantMessage,
    activeTurn: s.activeTurn,
    pendingApprovals: s.pendingApprovals,
    pendingRequests: s.pendingRequests,
    pendingFileEditApprovals: s.pendingFileEditApprovals,
    pendingInterviews: s.pendingInterviews,
    runStatus: resolvedTurnStatus(s, composerTurnStatus(s.runStatus)) ?? "idle",
    chatWorking: s.runStatus !== "idle",
  };
}

function useConfirmedActivityOwner(
  handle: AcquiredChatSessionBinding["handle"],
  node: OutsideActivityTileRef,
  hostId: string,
): boolean {
  const viewerId = useAuthStore(signedInUserId);
  const move = useTaskMoveFreeze(node.epicId);
  return useStore(
    handle.store,
    (state) =>
      move === null &&
      handle.userId === viewerId &&
      handle.epicId === node.epicId &&
      handle.chatId === node.chatId &&
      handle.servingHostId === hostId &&
      node.ownerUserId !== undefined &&
      liveBotProposalOwner(handle, state) === node.ownerUserId,
  );
}

// A tab opened before the queue paused can have only one saved key. Keep
// the matching neighbours from its first held line while that tab is mounted.
function useActivitySelection(node: OutsideActivityTileRef) {
  const [saved, setSaved] = useState<OutsideActivityTileRef | null>(null);
  const selection =
    saved?.instanceId === node.instanceId && saved.memberKey === node.memberKey
      ? saved
      : node;
  function remember(line: ActivityLine | undefined) {
    if (!line?.held || !selection.memberKey || selection.siblingKeys) return;
    const siblingKeys = activitySiblings(
      line,
      selection.memberKey,
      selection.place,
    );
    if (siblingKeys) setSaved({ ...selection, siblingKeys });
  }
  return { selection, remember };
}

function ActivitySession(
  props: TileProps & {
    readonly binding: AcquiredChatSessionBinding;
    readonly hostId: string;
  },
): ReactNode {
  const { node, epicId, hostId, viewTabId, binding } = props;
  const { chatId, courier, ownerUserId } = node;
  const { handle, address, servingHostId } = binding;
  const { transcripts: views } = handle;
  const index = courier ? "focused" : "detailed";
  // This reader holds its own rows without moving the chat's viewport or switching its view.
  useEffect(() => views?.openHeld(index), [views, index]);
  const store = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        views?.subscribe(listener) ?? handle.store.subscribe(listener),
      [views, handle],
    ),
    () => views?.storeOf(index) ?? handle.store,
  );
  const loaded = useStore(store, (s) => s.snapshotLoaded);
  const gone = useStore(
    handle.store,
    (s) =>
      s.fatalClose !== null ||
      (ownerUserId !== undefined &&
        s.chat !== null &&
        s.chat.userId !== ownerUserId),
  );
  const hostLetsAct = useStore(handle.store, (s) =>
    sessionLetsAct(s, servingHostId),
  );
  const records = useStore(store, (s) => !!s.transcriptWindow.turns);
  const queueState = useStore(
    transcriptSendSource(handle.store, store, records),
    useShallow((s) => ({
      queue: s.queue,
      drainingQueueItems: s.drainingQueueItems,
      pendingActions: s.pendingActions,
      acceptedActions: s.acceptedActions,
    })),
  );
  const { queue, pendingActions } = queueState;
  const connectionStatus = useStore(handle.store, (s) => s.connectionStatus);
  const { queueCancel } = useChatActions(handle);
  const canCancel = chatTileCanAct(
    connectionStatus,
    hostLetsAct,
    useAuthStore((s) => s.profile !== null),
  );
  const heldSends = useMemo(
    () =>
      courier
        ? heldPromptActions(
            queue,
            true,
            queueItemsInFlight(pendingActions),
            canCancel ? (item) => queueCancel(item.queueItemId) : null,
          )
        : null,
    [courier, queue, pendingActions, canCancel, queueCancel],
  );
  const chat = useChatById(chatId);
  const { canEdit } = chatProposalRights({
    chat,
    confirmedOwner: useConfirmedActivityOwner(handle, node, hostId),
    liveMoveActiveHere: chatMoveActiveHere(
      hostId,
      useChatLiveMove(epicId, chatId),
      useChatLiveTransferCatchingUp({ epicId, chatId, hostId }),
    ),
    hostLetsAct,
    canEditTask: isEditableRole(useEpicPermissionRole()),
    readOnlyNotice: null,
  });
  const attachmentScope = useChatTileAttachmentScope({
    attachmentHostId: undefined,
    servingHostId,
    tabHostId: hostId,
    tabHostClient: useTabHostClient(),
    epicId,
    chatId,
  });
  const setFilter = useEpicCanvasStore(
    (s) => s.updateOutsideActivityFilterInTab,
  );
  const scope = useCourierChatScopeValue(epicId, chatId, hostId, false);
  const { selection, remember } = useActivitySelection(node);
  const published = useVisibleActivityLine(store, courier, selection);
  remember(published);
  // A partial legacy line still needs this reader to hold its missing neighbours.
  const legacyMember = useStore(store, (state) =>
    isWindowedTranscript(state) &&
    state.transcriptWindow.outsideView === undefined
      ? node.memberKey
      : undefined,
  );
  if (gone) return <ActivityGone />;
  if (!loaded) return <ActivityLoading />;

  return (
    <ChatTileSessionContext value={{ epicId, address, hostId }}>
      <ChatOwnerContext value={ownerUserId ?? null}>
        <ChatHostContext value={hostId}>
          <ChatTranscriptProvider
            value={{ chatId, hostId, payerHostId: hostId }}
          >
            <TranscriptOnScreenContext value={store}>
              <ChatAttachmentScopeContext value={attachmentScope}>
                <ProposalEditContext value={hostLetsAct ? canEdit : false}>
                  <CourierSkinContext value={courier}>
                    <CourierChatScopeContext value={courier ? scope : null}>
                      <HeldSendContext value={heldSends}>
                        <ActivityGroupOpenStoreProvider
                          key={node.filter}
                          store={null}
                        >
                          {published &&
                          (published.complete || legacyMember === undefined) ? (
                            <OutsideActivityView
                              node={node}
                              onDemand={store.getState().holdTranscriptOrdinals}
                              onFilter={(filter) =>
                                setFilter(viewTabId, node.instanceId, filter)
                              }
                              line={published}
                            />
                          ) : (
                            <RestoredActivity
                              {...props}
                              store={store}
                              legacyMember={legacyMember}
                              target={selection}
                              queueState={queueState}
                            />
                          )}
                        </ActivityGroupOpenStoreProvider>
                      </HeldSendContext>
                    </CourierChatScopeContext>
                  </CourierSkinContext>
                </ProposalEditContext>
              </ChatAttachmentScopeContext>
            </TranscriptOnScreenContext>
          </ChatTranscriptProvider>
        </ChatHostContext>
      </ChatOwnerContext>
    </ChatTileSessionContext>
  );
}

/** A phone or a restored activity tab can be the chat's only mounted reader. */
function RestoredActivity({
  node,
  epicId,
  viewTabId,
  store,
  legacyMember,
  target,
  queueState,
}: TileProps & {
  readonly target: OutsideActivityTileRef;
  readonly queueState: TranscriptQueueState;
  readonly store: StoreApi<ChatSessionState>;
  readonly legacyMember: string | undefined;
}): ReactNode {
  const { chatId, courier } = node;
  const profile = useAuthStore((s) => s.profile);
  const identify = usePersonIdentityResolver();
  const display = useMemo(
    () =>
      renderedMessagesDisplayContext(
        {
          profile,
          collaborators: [],
          modelLabels: new Map(),
          modelReasoningLabels: new Map(),
          modelServiceTierLabels: new Map(),
        },
        identify,
        null,
      ),
    [profile, identify],
  );
  const window = useStore(store, (s) =>
    isWindowedTranscript(s) ? s.transcriptWindow : null,
  );
  const input = useStore(store, useShallow(selectTranscript));
  const pendingUserMessages = useStore(
    store,
    useShallow(transcriptPendingRows),
  );
  const liveAssistantMessage = useFocusedLiveMessage(
    input.liveAssistantMessage,
    courier,
  );
  const waitingPersonSends = useMemo(() => {
    if (!courier) return undefined;
    const projected = transcriptQueue(queueState, input.messages);
    return splitWaitingPersonSends(projected, true).waiting.filter(
      isWaitingServiceMessage,
    );
  }, [courier, queueState, input.messages]);
  const displayedMessages = useRenderedMessages(
    {
      ...input,
      pendingUserMessages,
      ...recordProjection(window, courier),
      waitingPersonSends,
      liveAssistantMessage,
      epicId,
      ownerId: chatId,
      ownerKind: "chat",
      viewTabId,
    },
    display,
  );
  const hold = useStore(store, (s) => s.holdTranscriptOrdinals);
  const exchangePeers = useChatExchangePeers(chatId);
  const transcriptDerived = useStore(store, (s) => s.transcriptDerived);
  const {
    workerSkillChanges: workerChanges,
    pinnedTodoRenderState: { messages },
  } = usePaintedChatRows({
    taskId: epicId,
    chatId,
    displayedMessages,
    foldWindow: window,
    transcriptDerived,
    activeTurnId: input.activeTurn?.turnId ?? null,
    courierSkin: courier,
  });
  const { oldHistory } = useDrawnOldHistory(chatId, courier);
  const cut = useMemo(
    () => oldHistoryCut({ oldHistory, messages, window }),
    [oldHistory, messages, window],
  );
  const { renderedMessages, outsideEvents, omittedRowMemory, projectBotRows } =
    useChatDrawing({
      messages,
      transcriptWindow: window,
      courierSkin: courier,
      exchangePeers,
      oldHistoryCutNow: cut,
      judgingApprovalIds: useJudgingApprovalIds(store),
      workerChanges,
    });
  const rows = useMemo(() => {
    const rowView = projectBotRows
      ? courierRowView({
          messages,
          drawn: renderedMessages,
          cut,
          transcript: window,
          tailStart: window?.rowCount ?? 0,
          fetchStart: window?.rowCount ?? 0,
          saved: null,
          exchangePeers,
          workerChanges,
          omittedRowMemory,
        })
      : null;
    return transcriptRowsForView(
      transcriptListRows({
        window,
        projected: messages,
        splitLongTurns: true,
        // The selected line can be inside Earlier conversation.
        oldHistory: cut?.kind === "fold" ? { cut, open: true } : null,
        rendered: renderedMessages,
      }),
      rowView,
    );
  }, [
    window,
    messages,
    renderedMessages,
    cut,
    projectBotRows,
    exchangePeers,
    workerChanges,
    omittedRowMemory,
  ]);
  const skeleton = window?.skeleton;
  const openStore = useActivityGroupStoreFromContext();
  const worker = useChatTitleKind(chatId) === "agent";
  const {
    lines,
    targets,
    rows: folded,
  } = useFoldedOutsideRows({
    view: outsideActivityView(worker, projectBotRows),
    rows,
    turnEvents: outsideEvents,
    activityReplies: window?.activityReplies,
    skeleton,
    carried: window?.carriedSkeleton,
    awaitingIndex:
      window !== null && window.rowCount > 0 && !window.skeletonComplete,
    openStore,
  });
  const { selection, remember } = useActivitySelection(target);
  const line = activityTabLine({ lines, targets }, selection);
  remember(line);
  const demand = useMemo(
    () => activityTabOrdinals(line, folded, skeleton, legacyMember),
    [line, folded, skeleton, legacyMember],
  );
  useEffect(() => (demand.length ? hold(demand) : undefined), [hold, demand]);
  const setFilter = useEpicCanvasStore(
    (s) => s.updateOutsideActivityFilterInTab,
  );
  if (
    !line &&
    activityTabWaiting(rows, demand, window?.skeletonComplete ?? true)
  )
    return <ActivityLoading />;
  return (
    <OutsideActivityView
      node={node}
      line={line ?? null}
      onDemand={hold}
      onFilter={(filter) => setFilter(viewTabId, node.instanceId, filter)}
    />
  );
}
