import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { Conversation, Thread } from "../client";
import { Transcript } from "./transcript";

interface Address {
  epicId: string;
  chatId: string;
  hostId: string;
  userId: string;
}

interface PendingSend {
  actionId: string;
  messageId: string;
  finish(error: Error | null): void;
}

const uncertain = "Delivery unconfirmed. Check the chat before sending again.";
const readOnly = "This chat is read-only on this phone.";
const chatError = "Something went wrong. Check this chat on your computer.";
const ignore = () => undefined;

export function openThread(
  streamClient: IStreamClient<HostStreamRpcRegistry>,
  { epicId, chatId, hostId, userId }: Address,
  onChange: (state: Conversation) => void,
  threads: Set<Thread>,
): Thread {
  const transcript = new Transcript(userId);
  let state: Conversation = {
    messages: [],
    status: "connecting",
    readOnly: false,
    working: false,
    error: null,
  };
  let closed = false;
  let hasSnapshot = false;
  let settings: ChatRunSettings | null = null;
  let refused = false;
  let pending: PendingSend | null = null;
  function publish(patch: Partial<Conversation>): void {
    if (closed) return;
    state = { ...state, ...patch };
    onChange(state);
  }
  function matches(frame: { epicId: string; chatId: string }): boolean {
    return (
      !closed &&
      state.status !== "closed" &&
      frame.epicId === epicId &&
      frame.chatId === chatId
    );
  }

  const stream = new ChatStreamClient({
    wsStreamClient: streamClient,
    epicId,
    chatId,
    expected: { ownerUserId: userId, publicId: null },
    expectationChecked: false,
    onExpectationChecked: ignore,
    callbacks: {
      onConnectionStatus(status, _reason, _retryCause, continuity) {
        if (closed || state.status === "closed") return;
        if (status === "closed") {
          pending?.finish(new Error(uncertain));
          publish({
            status,
            working: false,
            error: "Chat disconnected.",
          });
          return;
        }
        // A held subscription resumes in place. A new subscription needs
        // fresh access and settings from its own snapshot before sending.
        if (status === "open") {
          if (continuity === "continued" && hasSnapshot)
            publish({ status: "ready" });
          return;
        }
        if (continuity !== "held") {
          hasSnapshot = false;
          pending?.finish(new Error(uncertain));
        }
        publish({ status });
      },
      onWindowedSnapshot(frame) {
        if (!matches(frame)) return;
        const { snapshot } = frame;
        const { access, chat } = snapshot;
        if (
          access.ownerUserId !== userId ||
          chat.userId !== userId ||
          chat.hostId !== hostId ||
          chat.id !== chatId
        ) {
          publish({
            status: "closed",
            working: false,
            error: "This chat is unavailable.",
          });
          thread.close();
          return;
        }
        if (!transcript.snapshot(snapshot)) return;
        hasSnapshot = true;
        settings =
          access.canAct && access.role === "owner" ? chat.settings : null;
        refused =
          snapshot.chatKind === "agent" || snapshot.personWriteRefusal != null;
        if (
          pending &&
          snapshot.tail.messages.some(
            (m) => m.role === "user" && m.messageId === pending?.messageId,
          )
        ) {
          pending.finish(null);
        }
        publish({
          status: "ready",
          messages: transcript.messages(),
          working: snapshot.runStatus !== "idle",
          readOnly: refused || !settings,
          error: refused || !settings ? readOnly : null,
        });
      },
      onPersonWriteChanged(frame) {
        if (!matches(frame)) return;
        refused =
          frame.chatKind === "agent" || frame.personWriteRefusal !== null;
        publish({
          readOnly: refused || !settings,
          error: refused || !settings ? readOnly : null,
        });
      },
      onTurnStateChanged(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        transcript.turn(frame.activeTurn?.turnId ?? null);
        publish({ working: frame.runStatus !== "idle" });
      },
      onBlockDelta(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        if (frame.event.type === "error") publish({ error: chatError });
        if (transcript.delta(frame.event))
          publish({ messages: transcript.messages() });
      },
      onMessageAccepted(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        if (pending?.messageId === frame.message.messageId)
          pending.finish(null);
        transcript.accept(frame.message);
        publish({ messages: transcript.messages() });
      },
      onQueueChanged(frame) {
        if (!matches(frame) || !hasSnapshot) return;
        transcript.queue(frame.queue);
        publish({ messages: transcript.messages() });
      },
      onActionAck(frame) {
        if (
          !matches(frame) ||
          frame.action !== "send" ||
          frame.clientActionId !== pending?.actionId
        )
          return;
        pending.finish(
          frame.status === "accepted"
            ? null
            : new Error(frame.reason || "Message declined."),
        );
      },
      onErrorNotice(frame) {
        if (!matches(frame) || frame.notice.severity !== "error") return;
        if (pending && frame.notice.clientActionId === pending.actionId)
          pending.finish(new Error(chatError));
        publish({ error: chatError });
      },
      onIndexChanged(frame) {
        if (
          matches(frame) &&
          frame.changes.some((change) => change.type === "reindexed")
        ) {
          stream.requestResnapshot();
        }
      },
      readSkeletonResume: () => null,
      onSnapshot(frame) {
        if (!matches(frame)) return;
        publish({
          status: "closed",
          working: false,
          error: "Update Traycer on your computer to open this chat.",
        });
        thread.close();
      },
      onSkeletonChunk: ignore,
      onRange: ignore,
      onAccumulatedChanges: ignore,
      onMessageDeliveryChanged: ignore,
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
    },
  });

  const thread: Thread = {
    async send(text) {
      if (closed || state.status !== "ready")
        throw new Error("Wait for the chat to reconnect.");
      if (refused || !settings) throw new Error(readOnly);
      if (pending) throw new Error("Wait for the last message to send.");
      if (!text.trim()) throw new Error("Enter a message.");
      const currentSettings = settings;
      const actionId = globalThis.crypto.randomUUID();
      const messageId = globalThis.crypto.randomUUID();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error(uncertain)), 30_000);
        function finish(error: Error | null): void {
          if (pending?.actionId !== actionId) return;
          clearTimeout(timer);
          pending = null;
          if (error) reject(error);
          else resolve();
        }
        pending = { actionId, messageId, finish };
        try {
          stream.sendAction({
            kind: "send",
            epicId,
            chatId,
            hasBinaryPayload: false,
            clientActionId: actionId,
            messageId,
            sender: { type: "user", userId },
            settings: currentSettings,
            accountContext: { type: "PERSONAL" },
            sentFromHostId: null,
            deliveryPolicy: "auto",
            browserAnnotations: [],
            worktreeIntent: null,
            content: {
              type: "doc",
              content: text.split(/\r?\n/).map((line) => ({
                type: "paragraph",
                content: line ? [{ type: "text", text: line }] : [],
              })),
            },
          });
        } catch {
          finish(new Error(uncertain));
        }
      });
    },
    close() {
      if (closed) return;
      closed = true;
      threads.delete(thread);
      pending?.finish(new Error(uncertain));
      stream.close();
    },
  };
  threads.add(thread);
  onChange(state);
  return thread;
}
