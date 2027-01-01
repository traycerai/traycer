import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
  type ChatAccess,
  type ChatPersonWriteRefusal,
  type ChatRunSettings,
  type ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import { ShareFailure, noAccess } from "./share-failure";

/** How long the chat's computer may take to open the chat and confirm. */
export const SEND_TIMEOUT_MS = 45_000;

/** The ids one share keeps for life, so sending it again adds it once. */
export interface ShareIds {
  readonly messageId: string;
  readonly clientActionId: string;
}

export interface ShareSend extends ShareIds {
  readonly epicId: string;
  readonly chatId: string;
  readonly userId: string;
  /** Whose chat this must still be: the person's own, or their team's. */
  readonly chatOwnerUserId: string;
  readonly content: JsonContent;
  /**
   * Asked right before each write: a sign-out, an account switch or Tracy
   * turned off while the chat was opening rejects with what to say.
   */
  readonly permitted: () => Promise<SharePermit>;
}

export interface SharePermit {
  /** The account the message is billed to. */
  readonly accountContext: AccountContext;
  /** What a chat nobody has written in yet starts with, if anything is known. */
  readonly firstSettings: ChatRunSettings | null;
}

interface ChatFacts {
  readonly access: ChatAccess;
  readonly settings: ChatRunSettings | null;
  readonly refusal: ChatPersonWriteRefusal | null;
}

function chatFacts(snapshot: {
  readonly access: ChatAccess;
  readonly chat: { readonly settings: ChatRunSettings | null };
  readonly personWriteRefusal?: ChatPersonWriteRefusal | null;
}): ChatFacts {
  return {
    access: snapshot.access,
    settings: snapshot.chat.settings,
    refusal: snapshot.personWriteRefusal ?? null,
  };
}

/**
 * Sends one message on the chat's own stream and resolves once its computer
 * has taken it. The frame goes out on every snapshot until it is answered: a
 * reconnect may have lost it, and the computer adds one `messageId` once.
 */
export function sendShare(
  client: IStreamClient<HostStreamRpcRegistry>,
  send: ShareSend,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let written = false;
    let chat: ChatStreamClient | null = null;
    let settled = false;
    const finish = (failure: ShareFailure | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chat?.close();
      if (failure === null) resolve();
      else reject(failure);
    };
    const unanswered = (): ShareFailure =>
      written
        ? new ShareFailure(
            "unconfirmed",
            "Traycer didn't confirm this was sent. Try again: it won't be added twice.",
          )
        : new ShareFailure(
            "offline",
            "This chat's computer didn't answer. Try again in a moment.",
          );
    // Once the frame is out, a later no says nothing about that first try.
    const refuse = (failure: ShareFailure): void => {
      finish(written ? unanswered() : failure);
    };
    let snapshots = 0;
    const onChat = async (facts: ChatFacts): Promise<void> => {
      snapshots += 1;
      const snapshot = snapshots;
      if (
        !facts.access.canAct ||
        facts.access.ownerUserId !== send.chatOwnerUserId
      ) {
        refuse(noAccess());
        return;
      }
      if (facts.refusal !== null) {
        refuse(new ShareFailure("no-access", facts.refusal.reason));
        return;
      }
      let permit: SharePermit;
      try {
        permit = await send.permitted();
      } catch (error) {
        refuse(error instanceof ShareFailure ? error : unanswered());
        return;
      }
      if (settled || snapshot !== snapshots) return;
      const settings = facts.settings ?? permit.firstSettings;
      if (settings === null) {
        refuse(
          new ShareFailure(
            "refused",
            "Send this chat its first message in Traycer, then share to it.",
          ),
        );
        return;
      }
      const frame: ChatSubscribeClientFrame = {
        kind: "send",
        hasBinaryPayload: false,
        epicId: send.epicId,
        chatId: send.chatId,
        clientActionId: send.clientActionId,
        messageId: send.messageId,
        content: send.content,
        sender: { type: "user", userId: send.userId },
        settings,
        accountContext: permit.accountContext,
        sentFromHostId: null,
        deliveryPolicy: "auto",
        worktreeIntent: null,
        browserAnnotations: [],
      };
      written = true;
      chat?.sendAction(frame);
    };
    const callbacks: ChatStreamCallbacks = {
      ...UNREAD,
      // Which of the three carries it depends on the computer's version.
      onSnapshot: ({ snapshot }) => void onChat(chatFacts(snapshot)),
      onWindowedSnapshot: ({ snapshot }) => void onChat(chatFacts(snapshot)),
      onRecordFrame: (frame) => {
        if (frame.kind === "snapshot") void onChat(chatFacts(frame.snapshot));
      },
      onActionAck: (ack) => {
        if (ack.clientActionId !== send.clientActionId) return;
        finish(
          ack.status === "accepted"
            ? null
            : new ShareFailure(
                "refused",
                ack.reason ?? "This chat's computer refused the message.",
              ),
        );
      },
      onConnectionStatus: (status, reason) => {
        if (status !== "closed") return;
        const refused =
          reason?.kind === "fatalError" &&
          NOT_THIS_CHAT.has(reason.details.code);
        finish(refused && !written ? noAccess() : unanswered());
      },
    };
    const timer = setTimeout(() => finish(unanswered()), SEND_TIMEOUT_MS);
    chat = new ChatStreamClient({
      wsStreamClient: client,
      epicId: send.epicId,
      chatId: send.chatId,
      callbacks,
      expected: { ownerUserId: send.chatOwnerUserId, publicId: null },
      expectationChecked: false,
      onExpectationChecked: () => undefined,
    });
    if (settled) chat.close();
  });
}

/** What a computer closes the stream with when this is not that chat any more. */
const NOT_THIS_CHAT: ReadonlySet<string> = new Set([
  "CHAT_NOT_VISIBLE",
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
]);

const unread = (): void => undefined;

/** The rest of a chat's stream, which a share does not show. */
const UNREAD = {
  onMessageAccepted: unread,
  onMessageDeliveryChanged: unread,
  onQueueChanged: unread,
  onTurnStateChanged: unread,
  onBlockDelta: unread,
  onApprovalRequested: unread,
  onApprovalResolved: unread,
  onFileEditApprovalRequested: unread,
  onFileEditApprovalResolved: unread,
  onInterviewRequested: unread,
  onInterviewAnswered: unread,
  onInterviewErrored: unread,
  onRequestFrame: unread,
  onEventAppended: unread,
  onRestoreStarted: unread,
  onRestoreProgress: unread,
  onRestoreCompleted: unread,
  onErrorNotice: unread,
  onWorktreeStateChanged: unread,
  onManagedCommandsChanged: unread,
  onPortForwardsChanged: unread,
  onHeldUpdatesChanged: unread,
  onThinkingTokens: unread,
  onPersonWriteChanged: unread,
  onAccessPublicationChanged: unread,
  onChatHistoryChanged: unread,
  onCodexGoalChanged: unread,
  onSkeletonChunk: unread,
  onIndexChanged: unread,
  onRange: unread,
  onAccumulatedChanges: unread,
  readSkeletonResume: () => null,
} satisfies Partial<ChatStreamCallbacks>;
