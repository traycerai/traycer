import type { ReactNode } from "react";
import { CourierEmptyStart } from "@/components/courier/courier-empty-start";
import { useEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { chatRow } from "./chat-rows";

/**
 * A bot's empty conversation, as a new thread's is drawn: its mascot and its
 * name, with the message box at the bottom. It runs nothing until the person
 * sends its first message.
 */
export function NewBotStart(props: { readonly chatId: string }): ReactNode {
  // Drawn only for a bot of an open task (`useEmptyBotChatId`), so its store
  // is there.
  const bot = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return (
    <div className="flex h-full flex-col overflow-y-auto overscroll-y-contain">
      <CourierEmptyStart
        botChatId={props.chatId}
        appearance={bot?.appearance ?? null}
        title={displayTitle(bot?.title ?? "", "bot")}
        note={null}
      />
    </div>
  );
}
