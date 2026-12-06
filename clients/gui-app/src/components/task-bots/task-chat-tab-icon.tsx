import type { ReactNode } from "react";
import { MessagesSquare } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  taskChatTabMark,
  type TaskChatTabIdentity,
} from "@/components/task-bots/task-chat-tab-mark";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";

/**
 * A chat tab's icon in every tab surface: the canvas tab strip, the phone's
 * open-tabs menu and the phone's front-tab header. It works from the record
 * alone, so a saved, published, archived or orphan thread's tab wears the
 * thread mark with no panel row behind it. `fallback` is the icon the
 * surface drew before, for a tab {@link taskChatTabMark} leaves alone.
 */
export function TaskChatTabIcon(props: {
  readonly tab: TaskChatTabIdentity;
  readonly fallback: ReactNode;
}): ReactNode {
  const { chatId, ownerUserId } = props.tab;
  const mark = useMaybeEpicStore(
    (state) => taskChatTabMark(chatRow(state.chats.byId, chatId), ownerUserId),
    null,
  );
  if (mark === "thread") {
    return (
      <MessagesSquare
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
        data-testid="thread-tab-mark"
      />
    );
  }
  if (mark === "bot") return <StatedBotMascot chatId={chatId} />;
  return props.fallback;
}

/** A stated bot's own mascot, in its own look. */
function StatedBotMascot(props: { readonly chatId: string }): ReactNode {
  const appearance = useEpicStore(
    (state) => chatRow(state.chats.byId, props.chatId)?.appearance ?? null,
  );
  return <BotMascot chatId={props.chatId} appearance={appearance} />;
}
