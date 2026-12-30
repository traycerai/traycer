import type { ProductionChatStream } from "./chat-session-store";

type ChatStreamCallbacks = ProductionChatStream["callbacks"];

const ignored = (): void => undefined;

/**
 * The stream of a second transcript window, down to its transcript. The host
 * sends it every frame of a chat stream, and the chat's session answers all of
 * them from its own: a queue, an approval or a notice taken twice would be told
 * to the person twice, and charged to memory twice.
 *
 * What the transcript is built from stays: the rows and their bodies, the
 * running turn, and the open questions, whose rows are always kept loaded.
 */
export function transcriptWindowCallbacks(
  callbacks: ChatStreamCallbacks,
): ChatStreamCallbacks {
  const onWindowedSnapshot: ChatStreamCallbacks["onWindowedSnapshot"] = (
    frame,
  ) =>
    callbacks.onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        queue: { status: "idle", items: [] },
        pendingApprovals: [],
        pendingFileEditApprovals: [],
        pendingRequests: [],
        // Its chunks are ignored below, so a count here would read as a list
        // that never finishes arriving.
        accumulatedFileChangeCount: 0,
      },
    });
  return {
    ...callbacks,
    onWindowedSnapshot,
    onRecordFrame: (frame) => {
      if (frame.kind === "snapshot") onWindowedSnapshot(frame);
      else if (frame.kind !== "openingTranscript")
        callbacks.onRecordFrame(frame);
    },
    onActionAck: ignored,
    onMessageDeliveryChanged: ignored,
    onQueueChanged: ignored,
    onWaitingTriggerStatus: ignored,
    onApprovalRequested: ignored,
    onApprovalResolved: ignored,
    onFileEditApprovalRequested: ignored,
    onFileEditApprovalResolved: ignored,
    onRequestFrame: ignored,
    onRestoreStarted: ignored,
    onRestoreProgress: ignored,
    onRestoreCompleted: ignored,
    onErrorNotice: ignored,
    onWorktreeStateChanged: ignored,
    onManagedCommandsChanged: ignored,
    onPortForwardsChanged: ignored,
    onHeldUpdatesChanged: ignored,
    onThinkingTokens: ignored,
    onPersonWriteChanged: ignored,
    onAccessPublicationChanged: ignored,
    onChatHistoryChanged: ignored,
    onCodexGoalChanged: ignored,
    onAccumulatedChanges: ignored,
    // The chat's own session has it, and only one view opens at a time.
    openingTranscript: undefined,
  };
}
