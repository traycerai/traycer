import type { ReactElement } from "react";
import type {
  ChatAppearance,
  ChatAppearanceSprite,
} from "@traycer/protocol/host/epic/chat-appearance";
import {
  BotMascotFrame,
  type BotMascotSize,
} from "@/components/task-bots/bot-mascot-frame";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { useTaskSpriteSheet } from "@/components/task-bots/use-task-sprite-sheet-source";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useBotAppearance } from "@/lib/task-bots/bot-appearance";
import {
  chatMascot,
  chatMascotColor,
  MASCOT_AT_REST,
} from "@/lib/task-bots/mascot-mark";
import { spriteCellCrop } from "@/lib/task-bots/sprite-sheet";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * A bot's mascot, at tab size unless `size` says otherwise. `appearance`
 * null draws the figure the chat id itself determines, or the plain one for
 * the assistant task's bot. A bot whose look names
 * a sheet icon draws that icon once the sheet's image is held, and the mascot
 * until then or when the sheet has no such cell. `taskId` is the bot's task
 * where the caller knows it; `null` takes the surrounding open task's.
 */
export function BotMascot(props: {
  readonly chatId: string;
  readonly appearance: ChatAppearance | null;
  readonly taskId: string | null;
  readonly size?: BotMascotSize;
}): ReactElement {
  const sessionTaskId = useMaybeOpenEpicHandle()?.epicId ?? null;
  const taskId = props.taskId ?? sessionTaskId;
  const appearance = useBotAppearance(taskId, props.appearance);
  const icon = appearance?.sprite ?? null;
  if (icon !== null) {
    return (
      <SpriteBotMascot
        chatId={props.chatId}
        appearance={appearance}
        icon={icon}
        taskId={taskId}
        size={props.size ?? "xs"}
      />
    );
  }
  return (
    <BotMascotFrame
      mascot={chatMascot(props.chatId, appearance)}
      pose={MASCOT_AT_REST}
      size={props.size ?? "xs"}
      sprite={null}
      testId={`bot-mascot-${props.chatId}`}
    />
  );
}

/** The reads a sheet icon needs, kept off every bot that names none. */
function SpriteBotMascot(props: {
  readonly chatId: string;
  readonly appearance: ChatAppearance | null;
  readonly icon: ChatAppearanceSprite;
  readonly taskId: string | null;
  readonly size: BotMascotSize;
}): ReactElement {
  const sheet = useTaskSpriteSheet(props.taskId, props.icon.sheet);
  const crop =
    sheet === null
      ? null
      : spriteCellCrop(sheet.columns, sheet.rows, props.icon.cell);
  return (
    <BotMascotFrame
      mascot={chatMascot(props.chatId, props.appearance)}
      pose={MASCOT_AT_REST}
      size={props.size}
      sprite={
        sheet === null || crop === null
          ? null
          : {
              url: sheet.url,
              crop,
              color: chatMascotColor(props.chatId, props.appearance),
            }
      }
      testId={`bot-mascot-${props.chatId}`}
    />
  );
}

/**
 * A bot's mascot by its chat id, where a bot is named beside a thread: a
 * thread's id draws its bot's, and a row with no saved look draws the one its
 * id determines. Tabs draw their faces through `TaskChatTabIcon`.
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
  return (
    <BotMascot chatId={mascotChatId} appearance={appearance} taskId={null} />
  );
}
