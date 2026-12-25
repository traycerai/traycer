import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { CreateChatInitialMessageV15 } from "@traycer/protocol/host/epic/unary-schemas";
import type { Remote } from "./creation";

const ignore = () => undefined;

// A detached epic.create may race the stream. Reuse both original ids so
// the host can deduplicate the send even if the snapshot predates the turn.
export async function confirmFirstMessage(
  remote: Remote,
  epicId: string,
  chatId: string,
  message: CreateChatInitialMessageV15,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let stream: ChatStreamClient | null = null;
    let settled = false;
    let sent = false;
    const timer = setTimeout(abort, 30_000);
    function abort() {
      finish(false);
    }
    function finish(ok: boolean) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      remote.signal.removeEventListener("abort", abort);
      resolve(ok);
      stream?.close();
    }
    if (remote.signal.aborted) return abort();
    remote.signal.addEventListener("abort", abort);
    try {
      stream = new ChatStreamClient({
        wsStreamClient: remote.streamClient,
        epicId,
        chatId,
        expected: { ownerUserId: remote.userId, publicId: null },
        expectationChecked: false,
        onExpectationChecked: ignore,
        callbacks: {
          onWindowedSnapshot(frame) {
            const { access, chat, tail, chatKind, personWriteRefusal } =
              frame.snapshot;
            if (
              frame.epicId !== epicId ||
              frame.chatId !== chatId ||
              chat.id !== chatId ||
              chat.hostId !== remote.hostId ||
              chat.userId !== remote.userId ||
              access.ownerUserId !== remote.userId
            )
              return abort();
            if (
              tail.messages.some(
                (m) => m.role === "user" && m.messageId === message.messageId,
              )
            )
              return finish(true);
            if (
              !access.canAct ||
              access.role !== "owner" ||
              chatKind === "agent" ||
              personWriteRefusal != null
            )
              return abort();
            if (settled || sent || !stream) return;
            sent = true;
            try {
              stream.sendAction({
                ...message,
                kind: "send",
                epicId,
                chatId,
                hasBinaryPayload: false,
                browserAnnotations: [],
                worktreeIntent: null,
                deliveryPolicy: "auto",
              });
            } catch {
              abort();
            }
          },
          onActionAck(frame) {
            if (
              frame.epicId === epicId &&
              frame.chatId === chatId &&
              frame.action === "send" &&
              frame.clientActionId === message.clientActionId
            )
              finish(frame.status === "accepted");
          },
          onMessageAccepted(frame) {
            if (
              frame.epicId === epicId &&
              frame.chatId === chatId &&
              frame.message.messageId === message.messageId
            )
              finish(true);
          },
          onErrorNotice({ notice }) {
            if (
              notice.severity === "error" &&
              notice.clientActionId === message.clientActionId
            )
              abort();
          },
          onConnectionStatus(status) {
            if (status === "closed") abort();
          },
          onSnapshot: abort,
          readSkeletonResume: () => null,
          onSkeletonChunk: ignore,
          onIndexChanged: ignore,
          onRange: ignore,
          onAccumulatedChanges: ignore,
          onMessageDeliveryChanged: ignore,
          onQueueChanged: ignore,
          onTurnStateChanged: ignore,
          onBlockDelta: ignore,
          onApprovalRequested: ignore,
          onApprovalResolved: ignore,
          onFileEditApprovalRequested: ignore,
          onFileEditApprovalResolved: ignore,
          onInterviewRequested: ignore,
          onInterviewAnswered: ignore,
          onInterviewErrored: ignore,
          onRequestFrame: ignore,
          onEventAppended: ignore,
          onRestoreStarted: ignore,
          onRestoreProgress: ignore,
          onRestoreCompleted: ignore,
          onWorktreeStateChanged: ignore,
          onManagedCommandsChanged: ignore,
          onPortForwardsChanged: ignore,
          onHeldUpdatesChanged: ignore,
          onThinkingTokens: ignore,
          onPersonWriteChanged: ignore,
          onAccessPublicationChanged: ignore,
          onChatHistoryChanged: ignore,
          onCodexGoalChanged: ignore,
        },
      });
      if (settled) stream.close();
    } catch {
      abort();
    }
  });
}
