import { useChatPrewarmSessionHandle } from "@/lib/registries/chat-session-registry";

/** Holds a chat's session open from the task's opening on, as `ChatStreamPrewarm` does. */
export function PrewarmedChatSession(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): null {
  useChatPrewarmSessionHandle(props.epicId, props.chatId, props.hostId, true);
  return null;
}
