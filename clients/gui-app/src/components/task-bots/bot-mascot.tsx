import type { ReactElement } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  BotMascotFrame,
  type IdentityAvatarSize,
} from "@/components/task-bots/bot-mascot-frame";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { useEpicStore } from "@/hooks/use-epic-store";
import { chatMascot, MASCOT_AT_REST } from "@/lib/task-bots/mascot-mark";

/**
 * A bot's mascot, at tab size unless `size` says otherwise. `appearance`
 * null draws the figure the chat id itself determines.
 */
export function BotMascot(props: {
  readonly chatId: string;
  readonly appearance: ChatAppearance | null;
  readonly size?: IdentityAvatarSize;
}): ReactElement {
  const mascot = chatMascot(props.chatId, props.appearance);
  return (
    <BotMascotFrame
      mascot={mascot}
      pose={MASCOT_AT_REST}
      size={props.size ?? "xs"}
      testId={`bot-mascot-${props.chatId}`}
    />
  );
}

/**
 * The mascot for a chat tab. A thread draws its bot's mascot, and a row
 * with no saved look draws the one its id determines.
 */
export function TaskChatTabMascot(props: {
  readonly chatId: string;
}): ReactElement {
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  const parentId = threadParentId(chat);
  const parent = useEpicStore((state) =>
    parentId === null ? null : chatRow(state.chats.byId, parentId),
  );
  const mascotChatId = parentId ?? props.chatId;
  const appearance = (parentId === null ? chat : parent)?.appearance ?? null;
  return <BotMascot chatId={mascotChatId} appearance={appearance} />;
}
