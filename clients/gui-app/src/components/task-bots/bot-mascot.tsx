import type { ReactElement } from "react";
import {
  botAppearanceSchema,
  type BotAppearance,
} from "@traycer/protocol/host/bot/schemas";
import { BotMascotFrame } from "@/components/bots/bot-mascot-frame";
import { useEpicStore } from "@/hooks/use-epic-store";
import { botMascot, MASCOT_AT_REST } from "@/lib/bots/mascot-mark";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * A bot's mascot at tab size. `appearance` null draws the figure the chat
 * id itself determines.
 */
export function BotMascot(props: {
  readonly chatId: string;
  readonly appearance: BotAppearance | null;
}): ReactElement {
  const mascot = botMascot(props.chatId, props.appearance, false);
  return (
    <BotMascotFrame
      mascot={mascot}
      pose={MASCOT_AT_REST}
      size="xs"
      testId={`bot-mascot-${props.chatId}`}
    />
  );
}

/**
 * The mascot for a chat tab. A thread draws its bot's mascot, and a row
 * with no readable look draws the one its id determines.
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
  const appearance = readAppearance(appearanceOf(parent) ?? appearanceOf(chat));
  return <BotMascot chatId={mascotChatId} appearance={appearance} />;
}

function chatRow(
  chats: Readonly<Record<string, ChatProjection>>,
  chatId: string,
): ChatProjection | null {
  if (!Object.hasOwn(chats, chatId)) return null;
  return chats[chatId];
}

function threadParentId(chat: ChatProjection | null): string | null {
  const threadOf = chat?.threadOf;
  if (threadOf === undefined || threadOf.length === 0) return null;
  return threadOf;
}

function appearanceOf(
  chat: ChatProjection | null,
): ChatAppearance | undefined {
  return chat?.appearance;
}

function readAppearance(
  appearance: ChatAppearance | undefined,
): BotAppearance | null {
  if (appearance === undefined) return null;
  const parsed = botAppearanceSchema.safeParse(appearance);
  return parsed.success ? parsed.data : null;
}
