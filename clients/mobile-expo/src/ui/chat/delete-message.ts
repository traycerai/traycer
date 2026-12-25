import { Alert } from "react-native";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { Thread } from "../../client";
import { haptic, toast } from "../parts";
import { clearsLater, EDIT_WAITS, mayEditMessage } from "./composer/editing";

/**
 * Asks, then deletes a message this person sent. The computer cuts the chat
 * there, so everything after the message goes with it.
 */
export function askToDelete(thread: Thread, message: ChatMessage): void {
  const { persistentMessageId: messageId } = message;
  if (messageId === null) return;
  haptic("warning");
  Alert.alert(
    "Delete this message?",
    clearsLater(thread.session.store.getState(), messageId)
      ? "Everything after it in this chat is deleted too. This can’t be undone."
      : "This can’t be undone.",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => void deleteFrom(thread, message, messageId),
      },
    ],
  );
}

async function deleteFrom(
  thread: Thread,
  message: ChatMessage,
  messageId: string,
): Promise<void> {
  const refuse = (reason: string) => toast({ message: reason, tone: "error" });
  // A turn may have started while the question was open.
  const state = thread.session.store.getState();
  if (!mayEditMessage(state, message)) return refuse(EDIT_WAITS);
  const actionId = state.deleteMessageSuffix(messageId);
  if (actionId === null) return refuse("Couldn’t delete this message.");
  const refusal = await thread.settled(actionId);
  if (refusal !== null) refuse(refusal.reason);
}
