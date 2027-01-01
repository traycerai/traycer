import { useMemo } from "react";
import { isAssistantTaskId } from "@traycer/protocol/host/epic/assistant-task";
import type {
  ChatRunSettings,
  ChatActiveTurn,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import type { InterviewAnswer } from "@traycer/protocol/persistence/epic/schemas";
import type { RuntimeApprovalDecision } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type {
  ChatSessionStoreHandle,
  ChatSessionState,
  EditUserMessageInput,
  InterviewDeliveryRetryIdentity,
  QueuedSteerOrigin,
  SendChatSessionMessageInput,
  SentChatMessageAction,
  SubmitQueueEditInput,
} from "@/stores/chats/chat-session-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { takeRequestsFromQueue } from "@/lib/factory-dashboard/drafted-requests";

/**
 * The store's own input, not a copy of it. A hand-typed restatement here drifts
 * silently: `tsc` only ever sees the proxy forwarding an object literal, so a
 * field added to the store's parameter and never added here type-checks clean
 * and loses that field at the boundary.
 */
type SendChatMessageInput = SendChatSessionMessageInput;

/**
 * Memoised stable callbacks bound to a `ChatSessionStoreHandle`.
 *
 * `useChatActions(handle)` consolidates every action the tile needs into
 * a single memoised object. The actions read store state fresh on
 * invocation (via `handle.store.getState()`), so the chat-session store
 * remains the single source of truth - these are just typed proxies.
 */
export interface ChatActions {
  readonly sendMessage: (
    input: SendChatMessageInput,
  ) => SentChatMessageAction | null;
  readonly deleteMessageSuffix: (fromMessageId: string) => string | null;
  readonly editUserMessage: (
    input: EditUserMessageInput,
  ) => SentChatMessageAction | null;
  readonly revertFileChanges: (
    fromMessageId: string | null,
    filePaths: ReadonlyArray<string> | null,
    revertArtifacts: boolean,
  ) => string | null;
  readonly stopTurn: () => string | null;
  readonly stopBackgroundItem: (taskId: string) => string | null;
  readonly stopAllBackgroundItems: () => string | null;
  readonly stopBackgroundSession: () => string | null;
  readonly pauseQueue: () => string | null;
  readonly resumeQueue: () => string | null;
  readonly queueEdit: (
    queueItemId: string,
    content: JsonContent,
  ) => string | null;
  readonly queueSettingsUpdate: (
    queueItemId: string,
    settings: ChatRunSettings,
  ) => string | null;
  /** See `ChatSessionState.submitQueueEdit`. */
  readonly submitQueueEdit: (input: SubmitQueueEditInput) => string | null;
  /** See `ChatSessionState.checkSendDelivery`. */
  readonly checkSendDelivery: () => void;
  readonly restampQueuedItemSettings: (
    settings: ChatRunSettings,
    excludeQueueItemId: string | null,
  ) => void;
  readonly updateActivePermissionMode: (
    permissionMode: PermissionMode,
  ) => string | null;
  readonly updateActiveProfile: (
    harnessId: GuiHarnessId,
    profileId: string | null,
  ) => string | null;
  readonly queueCancel: ChatSessionState["queueCancel"];
  readonly queueReorder: (
    queueItemId: string,
    beforeQueueItemId: string | null,
  ) => string | null;
  readonly queueSteerNow: (
    queueItemId: string,
    newSettings: ChatRunSettings | null,
    restartConfirmed: boolean,
    origin: QueuedSteerOrigin,
  ) => string | null;
  readonly queueAbortSteer: (queueItemId: string) => string | null;
  readonly approvalDecision: (
    approvalId: string,
    decision: RuntimeApprovalDecision,
  ) => string | null;
  readonly fileEditApprovalDecision: (
    approvalId: string,
    decision: RuntimeApprovalDecision,
  ) => string | null;
  readonly restoreCheckpoint: (
    checkpointId: string,
    revertArtifacts: boolean,
  ) => string | null;
  readonly interviewAnswer: (
    blockId: string,
    answers: ReadonlyArray<InterviewAnswer>,
  ) => string | null;
  readonly interviewSkip: (
    blockId: string,
    reason: string,
    draftAnswers: ReadonlyArray<InterviewAnswer> | undefined,
  ) => string | null;
  readonly interviewDeliveryRetry: (
    identity: InterviewDeliveryRetryIdentity,
  ) => string | null;
  readonly ackFailedSendRestoration: (clientActionId: string) => void;
  readonly ackAcceptedAction: (clientActionId: string) => void;
  readonly takeSetupFailedRestoration: (
    messageId: string,
  ) => JsonContent | null;
  readonly messageDeliveryRestored: ChatSessionState["messageDeliveryRestored"];
}

/**
 * Emits the semantic event only when the store accepted the dispatch (a
 * `null` result means the action was rejected locally and never left the
 * renderer). Analytics is best-effort by design: a dispatch the host later
 * rejects still counts as the user taking the action.
 */
function tracked<Result>(
  result: Result | null,
  emit: () => void,
): Result | null {
  if (result !== null) emit();
  return result;
}

/** Runs `then` if the chat's computer takes the action, and never if it refuses. */
function onceAccepted(
  store: ChatSessionStoreHandle["store"],
  clientActionId: string,
  then: () => void,
): void {
  const unsubscribe = store.subscribe((state) => {
    const accepted = Object.hasOwn(state.acceptedActions, clientActionId);
    if (!accepted && Object.hasOwn(state.pendingActions, clientActionId))
      return;
    unsubscribe();
    if (accepted) then();
  });
}

export function useChatActions(handle: ChatSessionStoreHandle): ChatActions {
  const shareExtension = useRunnerHostOrNull()?.shareExtension;
  return useMemo<ChatActions>(
    () => ({
      sendMessage: (input) => {
        const sent = handle.store.getState().sendMessage(input);
        const { sender } = input;
        if (
          sent !== null &&
          shareExtension !== undefined &&
          sender.type === "user" &&
          isAssistantTaskId(handle.epicId, sender.userId)
        ) {
          onceAccepted(handle.store, sent.clientActionId, () => {
            if (useSettingsStore.getState().tracyEnabled) {
              void shareExtension.messagedTracy(sender.userId);
            }
          });
        }
        return tracked(sent, () => {
          Analytics.getInstance().track(AnalyticsEvent.ChatMessageSent, {
            harness: input.settings.harnessId,
          });
        });
      },
      deleteMessageSuffix: (fromMessageId) =>
        tracked(
          handle.store.getState().deleteMessageSuffix(fromMessageId),
          () => {
            Analytics.getInstance().track(
              AnalyticsEvent.ChatMessageSuffixDeleted,
              null,
            );
          },
        ),
      editUserMessage: (input) =>
        tracked(handle.store.getState().editUserMessage(input), () => {
          Analytics.getInstance().track(AnalyticsEvent.ChatMessageEdited, null);
        }),
      revertFileChanges: (fromMessageId, filePaths, revertArtifacts) =>
        tracked(
          handle.store
            .getState()
            .revertFileChanges(fromMessageId, filePaths, revertArtifacts),
          () => {
            Analytics.getInstance().track(AnalyticsEvent.FileChangesReverted, {
              file_count: filePaths === null ? 0 : filePaths.length,
              revert_artifacts: revertArtifacts,
            });
          },
        ),
      stopTurn: () =>
        tracked(handle.store.getState().stopTurn(), () => {
          Analytics.getInstance().track(AnalyticsEvent.ChatStopped, {
            scope: "current",
          });
        }),
      stopBackgroundItem: (taskId) =>
        tracked(handle.store.getState().stopBackgroundItem(taskId), () => {
          Analytics.getInstance().track(
            AnalyticsEvent.ChatBackgroundItemStopped,
            { scope: "one" },
          );
        }),
      stopAllBackgroundItems: () =>
        tracked(handle.store.getState().stopAllBackgroundItems(), () => {
          Analytics.getInstance().track(
            AnalyticsEvent.ChatBackgroundItemStopped,
            { scope: "all" },
          );
        }),
      stopBackgroundSession: () =>
        tracked(handle.store.getState().stopBackgroundSession(), () => {
          Analytics.getInstance().track(
            AnalyticsEvent.ChatBackgroundItemStopped,
            { scope: "session" },
          );
        }),
      pauseQueue: () =>
        tracked(handle.store.getState().pauseQueue(), () => {
          Analytics.getInstance().track(AnalyticsEvent.ChatQueuePaused, null);
        }),
      resumeQueue: () =>
        tracked(handle.store.getState().resumeQueue(), () => {
          Analytics.getInstance().track(AnalyticsEvent.ChatQueueResumed, null);
        }),
      queueEdit: (queueItemId, content) =>
        tracked(handle.store.getState().queueEdit(queueItemId, content), () => {
          Analytics.getInstance().track(
            AnalyticsEvent.ChatQueueItemEdited,
            null,
          );
        }),
      queueSettingsUpdate: (queueItemId, settings) =>
        handle.store.getState().queueSettingsUpdate(queueItemId, settings),
      submitQueueEdit: (input) => {
        const { queue, submitQueueEdit } = handle.store.getState();
        const row = queue.items.find(
          (item) => item.queueItemId === input.queueItemId,
        );
        return tracked(submitQueueEdit(input), () => {
          if (row?.kind === "prompt")
            takeRequestsFromQueue(
              handle.epicId,
              row.message.content,
              input.content,
            );
          Analytics.getInstance().track(
            AnalyticsEvent.ChatQueueItemEdited,
            null,
          );
          // The same event a row's own steer arrow records: save-and-steer is
          // that steer with the edit in front of it.
          if (input.intent === "steer") {
            Analytics.getInstance().track(AnalyticsEvent.ChatQueueItemSteered, {
              settings_changed: true,
            });
          }
        });
      },
      checkSendDelivery: () => handle.store.getState().checkSendDelivery(),
      restampQueuedItemSettings: (settings, excludeQueueItemId) =>
        handle.store
          .getState()
          .restampQueuedItemSettings(settings, excludeQueueItemId),
      updateActivePermissionMode: (permissionMode) =>
        handle.store.getState().updateActivePermissionMode(permissionMode),
      updateActiveProfile: (harnessId, profileId) =>
        handle.store.getState().updateActiveProfile(harnessId, profileId),
      queueCancel: (target) =>
        tracked(handle.store.getState().queueCancel(target), () => {
          Analytics.getInstance().track(
            AnalyticsEvent.ChatQueueItemCancelled,
            null,
          );
        }),
      queueReorder: (queueItemId, beforeQueueItemId) =>
        tracked(
          handle.store.getState().queueReorder(queueItemId, beforeQueueItemId),
          () => {
            Analytics.getInstance().track(
              AnalyticsEvent.ChatQueueItemReordered,
              null,
            );
          },
        ),
      queueSteerNow: (queueItemId, newSettings, restartConfirmed, origin) =>
        tracked(
          handle.store
            .getState()
            .queueSteerNow(queueItemId, newSettings, restartConfirmed, origin),
          () => {
            Analytics.getInstance().track(AnalyticsEvent.ChatQueueItemSteered, {
              settings_changed: newSettings !== null,
            });
          },
        ),
      queueAbortSteer: (queueItemId) =>
        handle.store.getState().queueAbortSteer(queueItemId),
      approvalDecision: (approvalId, decision) =>
        tracked(
          handle.store.getState().approvalDecision(approvalId, decision),
          () => {
            Analytics.getInstance().track(AnalyticsEvent.ApprovalDecided, {
              decision: decision.approved ? "approved" : "denied",
            });
          },
        ),
      fileEditApprovalDecision: (approvalId, decision) =>
        tracked(
          handle.store
            .getState()
            .fileEditApprovalDecision(approvalId, decision),
          () => {
            Analytics.getInstance().track(
              AnalyticsEvent.FileEditApprovalDecided,
              { decision: decision.approved ? "approved" : "denied" },
            );
          },
        ),
      restoreCheckpoint: (checkpointId, revertArtifacts) =>
        tracked(
          handle.store
            .getState()
            .restoreCheckpoint(checkpointId, revertArtifacts),
          () => {
            Analytics.getInstance().track(AnalyticsEvent.CheckpointRestored, {
              revert_artifacts: revertArtifacts,
            });
          },
        ),
      interviewAnswer: (blockId, answers) =>
        tracked(
          handle.store.getState().interviewAnswer(blockId, answers),
          () => {
            Analytics.getInstance().track(AnalyticsEvent.InterviewAnswered, {
              answer_count: answers.length,
            });
          },
        ),
      interviewSkip: (blockId, reason, draftAnswers) =>
        handle.store.getState().interviewSkip(blockId, reason, draftAnswers),
      interviewDeliveryRetry: (identity) =>
        handle.store.getState().interviewDeliveryRetry(identity),
      ackFailedSendRestoration: (clientActionId) =>
        handle.store.getState().ackFailedSendRestoration(clientActionId),
      ackAcceptedAction: (clientActionId) =>
        handle.store.getState().ackAcceptedAction(clientActionId),
      takeSetupFailedRestoration: (messageId) =>
        handle.store.getState().takeSetupFailedRestoration(messageId),
      messageDeliveryRestored: (input) =>
        handle.store.getState().messageDeliveryRestored(input),
    }),
    [handle.epicId, handle.store, shareExtension],
  );
}

// Re-exported for consumers that need to know the active-turn shape.
export type { ChatActiveTurn };
