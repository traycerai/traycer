import type { ReactElement } from "react";
import {
  botAppearanceSchema,
  type BotAppearance,
} from "@traycer/protocol/host/bot/schemas";
import { BotMascotFrame } from "@/components/bots/bot-mascot-frame";
import { useEpicStore } from "@/hooks/use-epic-store";
import { botMascot, MASCOT_AT_REST } from "@/lib/bots/mascot-mark";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * Look a chat summary may carry. The strings stay loose: a value this
 * client cannot draw falls back to the mascot derived from the chat id.
 */
interface ChatSummaryAppearance {
  readonly mark: { readonly kind: "mascot"; readonly shape: string } | null;
  readonly color: string | null;
  readonly eyewear?: string | null;
  readonly accessory?: string | null;
  readonly createdColor?: string | null;
}

/** Fields a chat row may grow before the projection type names them. */
interface ChatTabSource {
  readonly threadOf?: string | null;
  readonly appearance?: ChatSummaryAppearance;
}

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
  const appearance = readAppearance(
    appearanceOf(parent) ?? appearanceOf(chat),
  );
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
  if (chat === null) return null;
  const source: ChatTabSource = chat;
  const threadOf = source.threadOf;
  if (threadOf === undefined || threadOf === null || threadOf.length === 0) {
    return null;
  }
  return threadOf;
}

function appearanceOf(
  chat: ChatProjection | null,
): ChatSummaryAppearance | undefined {
  if (chat === null) return undefined;
  const source: ChatTabSource = chat;
  return source.appearance;
}

function readAppearance(
  appearance: ChatSummaryAppearance | undefined,
): BotAppearance | null {
  if (appearance === undefined) return null;
  const parsed = botAppearanceSchema.safeParse(appearance);
  return parsed.success ? parsed.data : null;
}
