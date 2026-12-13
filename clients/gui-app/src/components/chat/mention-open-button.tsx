import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { toast } from "sonner";
import type { MentionAttachment } from "@traycer/protocol/common/composer-mention-attrs";
import { useOpenTaskFromChip } from "@/components/chat/task-reference-chip";
import { chatRow } from "@/components/task-bots/chat-rows";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";

/** What a chat mention says when its chat is no longer in the task. */
export const MENTION_CHAT_GONE_NOTICE = "This chat is no longer in the task";

/** The task an @-mention names, and the chat in it when it names one. */
export interface MentionTarget {
  readonly taskId: string;
  readonly chatId: string | null;
}

/**
 * What an @-mention in a sent message opens: a task, or a chat or a bot of a
 * task; `null` for a mention that names nothing to open here.
 */
export function mentionTarget(
  mention: MentionAttachment,
): MentionTarget | null {
  if (!("epicId" in mention)) return null;
  switch (mention.contextType) {
    case "epic":
      return { taskId: mention.epicId, chatId: null };
    case "chat":
      return { taskId: mention.epicId, chatId: mention.chatId };
    case "bot":
      return { taskId: mention.epicId, chatId: mention.botTrunkChatId };
    default:
      return null;
  }
}

/**
 * A sent @-mention's chip as the control that opens what it names, with the
 * chip's own look: only the pointer and a key's focus ring tell it is one. A
 * task opens as a task's chip in a message does. A chat or a bot of the open
 * task opens as its row in the task panel does; one whose chat is gone opens
 * nothing and says so. A chat or a bot of another task opens that task.
 *
 * It takes the props a tooltip's trigger hands its child.
 */
export function MentionOpenButton(
  props: ComponentProps<"button"> & {
    readonly target: MentionTarget;
    readonly title: string;
    readonly children: ReactNode;
  },
): ReactNode {
  const { target, title, className, onClick, ...rest } = props;
  const openEpicId = useMaybeOpenEpicId();
  const openTask = useOpenTaskFromChip(
    target.taskId,
    title,
    "message_mention_chip",
  );
  const open = (event: MouseEvent<HTMLElement>): void => {
    const { taskId, chatId } = target;
    if (chatId === null || taskId !== openEpicId) {
      openTask(event);
      return;
    }
    const handle = getOpenEpicRegistry().peek(taskId);
    const held =
      handle !== null &&
      chatRow(handle.store.getState().chats.byId, chatId) !== null;
    if (!held) {
      toast.error(MENTION_CHAT_GONE_NOTICE);
      return;
    }
    openTaskChat(taskId, chatId, null);
  };
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        className,
        "cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
      )}
      onClick={(event) => {
        onClick?.(event);
        open(event);
      }}
      onAuxClick={onMiddleClick(open)}
    />
  );
}
