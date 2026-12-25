import { chatSubscribeOpenRequestSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import type { SampleChat, SampleViewer } from "./chat-host";
import { refuse } from "./host/answers";
import type { SampleStreams } from "./host/streams";

/** Streams the chats `find` has, each to everyone who opens it. */
export function chatStreams(
  find: (epicId: string, chatId: string) => SampleChat | null,
): SampleStreams {
  return {
    "chat.subscribe"(params, push) {
      const { epicId, chatId } = chatSubscribeOpenRequestSchema.parse(params);
      const chat = find(epicId, chatId);
      if (chat === null)
        return refuse("CHAT_NOT_VISIBLE", "This chat isn’t here.");
      const viewer: SampleViewer = (frame) => push(frame, null);
      const detach = chat.attach(viewer);
      return {
        receive: (frame) => chat.receive(viewer, frame),
        close: detach,
      };
    },
  };
}
