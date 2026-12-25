import { nameChatKind } from "../../../../live/reference/chat-title-kinds";
import { sampleClient } from "../../../../live/sample/workspace";
import { nothingOpen } from "../../../../live/sample/waits";

/** An empty bot chat on the sample computer, for a real chat session. */
export async function openSampleBot() {
  const chat = { id: "chat-1", title: "Bot", kind: "bot" as const };
  nameChatKind("task-1", chat.id, "bot");
  const account = await sampleClient(false, () => ({
    tasks: [],
    chats: () => [
      {
        chat,
        history: () => [],
        reply: () => () => undefined,
        open: nothingOpen,
      },
    ],
    reply: () => () => undefined,
    delayMs: 0,
  })).signIn(() => undefined, new AbortController().signal);
  const computer = await account.connect("sample");
  return {
    computer,
    thread: computer.open("task-1", chat.id),
    close: () => account.signOut(),
  };
}
