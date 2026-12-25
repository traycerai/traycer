import { useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  canModifyChatMessages,
  editablePersistentMessageId,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { withCourierReplyTarget } from "@/components/courier/courier-reply-quote";
import {
  editSubmitNeedsRevertPrompt,
  resolveRevertScope,
  revertPromptArtifactCount,
} from "@/lib/chat/file-edits-below-message";
import {
  editClearsLaterMessages,
  editClearsQuotedMessage,
  messagesInEditOrder,
  ownEditableMessageIds,
} from "@/lib/chat/person-edit-gate";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { skeletonOrdinalByRowId } from "@/stores/chats/transcript-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { Thread } from "../../../client";
import { sampleProfile } from "../../../live/sample/records";
import { AppText, haptic, PrimaryButton, toast } from "../../parts";
import { type Navigator, useNavigator } from "../../shell/navigator";
import { mayAct } from "./access";
import type { ComposerMessage } from "./Composer";
import { fromContent, toContent } from "./document";
import { draftPort } from "./draft-port";

interface EditBase {
  /** What the field held right after the message opened. */
  readonly loaded: JsonContent;
  readonly messageId: string;
}

/** A waiting message open in the field. */
export interface QueuedEdit extends EditBase {
  readonly kind: "queued";
  readonly queueItemId: string;
  readonly sessionId: string;
}

/** A sent message open in the field. */
export interface SentEdit extends EditBase {
  readonly kind: "sent";
  readonly original: JsonContent;
}

export type FieldEdit = QueuedEdit | SentEdit;

export const EDIT_WAITS = "Wait for the current turn to finish.";

/** Whether a message already sent may be replaced now. */
export const mayModify = (state: ChatSessionState): boolean =>
  canModifyChatMessages({ canAct: mayAct(state), messageInput: true, state });

const inOrder = ({ messages, transcriptWindow }: ChatSessionState) =>
  transcriptWindow === null
    ? messages
    : messagesInEditOrder(messages, transcriptWindow.skeleton);

/** Whether the computer took a chat's first message and has not started it. */
function waitsToStart(
  { messageDelivery: delivery }: ChatSessionState,
  messageId: string,
): boolean {
  if (delivery?.messageId !== messageId) return false;
  const { phase } = delivery.state;
  return phase === "pending" || phase === "preparing";
}

/** Whether this person may edit or delete this message now. */
export function mayEditMessage(
  state: ChatSessionState,
  message: ChatMessage,
): boolean {
  const id = editablePersistentMessageId(message);
  return (
    id !== null &&
    !waitsToStart(state, id) &&
    mayModify(state) &&
    ownEditableMessageIds({
      messages: inOrder(state),
      profile: useAuthStore.getState().profile ?? sampleProfile,
    }).has(id)
  );
}

/** Whether a sent message is still in the chat, loaded or not. */
export const holdsSent = (
  { messages, transcriptWindow }: ChatSessionState,
  messageId: string,
): boolean =>
  messages.some((message) => message.messageId === messageId) ||
  (transcriptWindow !== null &&
    skeletonOrdinalByRowId(transcriptWindow.skeleton).has(messageId));

/** Whether sending an edit of this message removes others. */
export const clearsLater = (
  state: ChatSessionState,
  messageId: string,
): boolean =>
  editClearsLaterMessages({
    messages: inOrder(state),
    transcriptWindow: state.transcriptWindow,
    messageId,
  });

/** A draft that answers a message the edit removed keeps only its words. */
function dropClearedReply(
  state: ChatSessionState,
  editedMessageId: string,
  draftKey: string,
) {
  const port = draftPort(draftKey);
  const draft = fromContent(port.read());
  if (
    draft.reply !== null &&
    editClearsQuotedMessage({
      messages: state.messages,
      transcriptWindow: state.transcriptWindow,
      editedMessageId,
      quoted: draft.reply.quoted,
    })
  )
    port.write(toContent({ ...draft, reply: null }));
}

/**
 * Sends an edited message in place of the first one, asking about the files
 * changed since. True once the computer took it.
 */
export async function sendEdit({
  navigator,
  thread,
  edit,
  message,
  draftKey,
}: {
  navigator: Navigator;
  thread: Thread;
  edit: SentEdit;
  message: ComposerMessage;
  draftKey: string;
}): Promise<boolean> {
  const { store, userId } = thread.session;
  const refuse = (reason: string) => {
    toast({ message: reason, tone: "error" });
    return false;
  };
  const before = store.getState();
  const scope = resolveRevertScope({
    messages: inOrder(before),
    events: before.events,
    transcriptWindow: before.transcriptWindow,
    fromMessageId: edit.messageId,
  });
  const files = editSubmitNeedsRevertPrompt(scope)
    ? await askAboutFiles(
        navigator,
        revertPromptArtifactCount(scope),
        before.queue.items.length,
      )
    : { revert: false, artifacts: true };
  if (files === null) return false;
  const state = store.getState();
  if (!mayModify(state)) return refuse(EDIT_WAITS);
  const sent =
    userId === null
      ? null
      : state.editUserMessage({
          targetMessageId: edit.messageId,
          content: withCourierReplyTarget(edit.original, message.content),
          sender: { type: "user", userId },
          settings: message.settings,
          revertFileChanges: files.revert,
          revertArtifacts: files.artifacts,
        });
  if (sent === null)
    return refuse("Not sent. Your edit is still here. Try again.");
  const refusal = await thread.settled(sent.clientActionId);
  if (refusal !== null) return refuse(refusal.reason);
  dropClearedReply(state, edit.messageId, draftKey);
  return true;
}

interface FilesAnswer {
  readonly revert: boolean;
  readonly artifacts: boolean;
}

/** Null when the person closed the question. */
function askAboutFiles(
  navigator: Navigator,
  artifacts: number | null,
  waiting: number,
): Promise<FilesAnswer | null> {
  return new Promise((resolve) => {
    let answer: FilesAnswer | null = null;
    haptic("warning");
    navigator.present({
      title: "Submit from a previous message?",
      detents: "fit",
      onClose: () => resolve(answer),
      render: () => (
        <FilesQuestion
          artifacts={artifacts}
          waiting={waiting}
          onAnswer={(chosen) => {
            answer = chosen;
          }}
        />
      ),
    });
  });
}

function FilesQuestion({
  artifacts,
  waiting,
  onAnswer,
}: {
  /** How many artifacts would go back too. Null when it can't be told. */
  artifacts: number | null;
  waiting: number;
  onAnswer: (answer: FilesAnswer) => void;
}) {
  const navigator = useNavigator();
  const [withArtifacts, setWithArtifacts] = useState(true);
  const choose = (revert: boolean) => () => {
    onAnswer({ revert, artifacts: withArtifacts });
    navigator.back();
  };
  return (
    <View style={styles.sheet}>
      <AppText kind="subhead" tone="muted">
        {"Submitting from a previous message will revert file changes to before this message and clear the messages after this one." +
          (waiting > 0
            ? ` ${waiting} queued ${waiting === 1 ? "message stays" : "messages stay"} queued and will send after the edited message when the queue next runs.`
            : "")}
      </AppText>
      {artifacts !== 0 && (
        <View style={styles.choice}>
          <AppText kind="body" style={styles.words}>
            {artifacts === null
              ? "Also revert artifacts"
              : `Also revert ${artifacts} ${artifacts === 1 ? "artifact" : "artifacts"}`}
          </AppText>
          <Switch value={withArtifacts} onValueChange={setWithArtifacts} />
        </View>
      )}
      <PrimaryButton label="Revert" onPress={choose(true)} />
      <PrimaryButton
        label="Don’t revert"
        kind="secondary"
        onPress={choose(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { padding: 16, gap: 14 },
  choice: { flexDirection: "row", alignItems: "center", gap: 12 },
  words: { flex: 1 },
});
