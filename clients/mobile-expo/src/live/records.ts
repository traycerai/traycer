import {
  localSendHiddenPromptIds,
  queueWithoutPersistedPrompts,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import { approvalAwaitingJudge } from "@/components/epic-canvas/renderers/chat-approval-visibility";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-effective-queue";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  isWindowedTranscript,
  projectQueueWithPendingCancellations,
  startedMessageDeliveryId,
  unansweredActionIds,
  withdrawnMessageDeliveryId,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { setupCardWindowsWithOwnedEvents } from "@/stores/chats/setup-card-rows";
import type { TranscriptRecords, TranscriptSource } from "../client";
import type { Readable } from "./directory/plane";
import { firstLoadedOrdinal, type EarlierState } from "./rows";
import { remember, sameFields } from "./remember";

const noIds: ReadonlySet<string> = new Set();

/**
 * What the transcript is drawn from, derived from the session as the
 * reference's chat tile derives it. An unchanged field keeps its object, and
 * so does the whole snapshot while no field changed.
 */
export function createRecords(
  handle: ChatSessionStoreHandle,
  steersByDefault: () => boolean,
  loading: Readable<EarlierState>,
): TranscriptSource {
  const userMessages = remember((messages: ChatSessionState["messages"]) =>
    messages.flatMap((message) =>
      message.role === "user"
        ? [{ role: "user" as const, messageId: message.messageId }]
        : [],
    ),
  );
  const queueOf = remember(
    (
      queue: ChatSessionState["queue"],
      drainingQueueItems: ChatSessionState["drainingQueueItems"],
      pendingActions: ChatSessionState["pendingActions"],
      acceptedActions: ChatSessionState["acceptedActions"],
      sent: ReturnedUserMessages,
    ) =>
      queueWithoutPersistedPrompts(
        projectQueueWithPendingCancellations(
          queueWithDrainingPrompts({ queue, drainingQueueItems }),
          pendingActions,
          acceptedActions,
        ),
        sent,
      ),
  );
  const waitingOf = remember(splitWaitingPersonSends);
  const hiddenOf = remember(
    (
      queue: ChatSessionState["queue"],
      drainingQueueItems: ChatSessionState["drainingQueueItems"],
    ) => localSendHiddenPromptIds({ queue, drainingQueueItems }),
  );
  const unansweredOf = remember(unansweredActionIds);
  const setupOf = remember(
    (
      identities: SetupIdentities,
      spans: ChatSessionState["transcriptWindow"]["spans"],
      staleSpans: ChatSessionState["transcriptWindow"]["staleSpans"],
      snapshotProvisionalEventIds: ChatSessionState["transcriptWindow"]["snapshotProvisionalEventIds"],
    ) =>
      setupCardWindowsWithOwnedEvents(identities, handle.chatId, {
        spans,
        staleSpans,
        snapshotProvisionalEventIds,
      }),
  );
  const judgingOf = remember(
    (approvals: ChatSessionState["pendingApprovals"]) => {
      const judging = approvals.filter(approvalAwaitingJudge);
      return judging.length === 0
        ? noIds
        : new Set(judging.map((approval) => approval.approvalId));
    },
  );
  const backgroundOf = remember((items: ChatSessionState["backgroundItems"]) =>
    items === undefined || items.length === 0
      ? noIds
      : new Set(
          items
            .filter((item) => item.kind !== "subagent")
            .map((item) => item.blockId),
        ),
  );

  function derive(state: ChatSessionState): TranscriptRecords {
    const queue = queueOf(
      state.queue,
      state.drainingQueueItems,
      state.pendingActions,
      state.acceptedActions,
      userMessages(state.messages),
    );
    const window = isWindowedTranscript(state) ? state.transcriptWindow : null;
    return {
      window,
      earlier: window === null ? null : earlierOf(window, loading.get()),
      messages: state.messages,
      events: state.events,
      rowContext: state.transcriptRowContext,
      setupCardWindows: setupOf(
        state.transcriptDerived?.setupCardWindows ?? noSetupCards,
        state.transcriptWindow.spans,
        state.transcriptWindow.staleSpans,
        state.transcriptWindow.snapshotProvisionalEventIds,
      ),
      pendingUserMessages: state.pendingUserMessages,
      pendingTurn: state.pendingTurn,
      turnObservedAt: state.turnObservedAt,
      queuedPromptMessageIds: hiddenOf(state.queue, state.drainingQueueItems),
      unansweredSendIds: unansweredOf(
        state.pendingActions,
        state.hashOnlyRecoveries,
      ),
      waitingPersonSends: waitingOf(queue, steersByDefault()).waiting,
      queueItems: queue.items,
      withdrawnMessageId: withdrawnMessageDeliveryId(state.messageDelivery),
      startedMessageId: startedMessageDeliveryId(state.messageDelivery),
      opening: null,
      liveAssistantMessage: state.liveAssistantMessage,
      activeTurn: state.activeTurn,
      pendingApprovals: state.pendingApprovals,
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingInterviews: state.pendingInterviews,
      // The row's own "Working" belongs to a running turn, not to queued or
      // background work that keeps the chat busy.
      runStatus:
        resolvedTurnStatus(
          { ...state, queueTurnContinuity: false },
          composerTurnStatus(state.runStatus),
        ) ?? "idle",
      chatWorking: state.runStatus !== "idle",
      judgingApprovalIds: judgingOf(state.pendingApprovals),
      backgroundToolBlockIds: backgroundOf(state.backgroundItems),
    };
  }

  let snapshot: TranscriptRecords | null = null;
  function getSnapshot(): TranscriptRecords {
    const next = derive(handle.store.getState());
    if (snapshot === null || !sameFields(snapshot, next)) snapshot = next;
    return snapshot;
  }
  return {
    getSnapshot,
    subscribe(listener) {
      let shown = getSnapshot();
      const look = () => {
        const next = getSnapshot();
        if (next === shown) return;
        shown = next;
        listener();
      };
      const stops = [handle.store.subscribe(look), loading.subscribe(look)];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

type ReturnedUserMessages = Parameters<typeof queueWithoutPersistedPrompts>[1];
type SetupIdentities = Parameters<typeof setupCardWindowsWithOwnedEvents>[0];
const noSetupCards: SetupIdentities = [];

function earlierOf(
  window: ChatSessionState["transcriptWindow"],
  loading: EarlierState,
): TranscriptRecords["earlier"] {
  if (firstLoadedOrdinal(window) === 0) return null;
  return loading ?? "available";
}
