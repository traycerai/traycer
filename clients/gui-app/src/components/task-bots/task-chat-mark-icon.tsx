import type { ReactNode } from "react";
import { MessagesSquare } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow, taskChatRole } from "@/components/task-bots/chat-rows";
import {
  taskChatMarkKind,
  type TaskChatMarkKind,
  type TaskChatTabIdentity,
} from "@/components/task-bots/task-chat-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { cn } from "@/lib/utils";

/**
 * What a chat of the open task wears, by {@link taskChatMarkKind}. `null`
 * outside a task, and for a chat the open task does not hold.
 */
function useTaskChatFace(
  tab: TaskChatTabIdentity,
  lineage: boolean,
): TaskChatMarkKind | null {
  return useMaybeEpicStore(
    (state) =>
      taskChatMarkKind({
        record: chatRow(state.chats.byId, tab.chatId),
        ownerUserId: tab.ownerUserId,
        role: taskChatRole(state, tab.chatId),
        lineage,
      }),
    null,
  );
}

/**
 * A chat tab's icon in every tab surface: the canvas tab strip, the phone's
 * open-tabs menu and the phone's front-tab header. A saved, published,
 * archived or orphan thread's tab wears the thread mark with no panel row
 * behind it. `worker` is the surface's own status icon with the worker mark
 * at rest, for an agent; `fallback` is the surface's ordinary icon, for a tab
 * no mark decides.
 */
export function TaskChatTabIcon(props: {
  readonly tab: TaskChatTabIdentity;
  readonly lineage: boolean;
  readonly worker: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const face = useTaskChatFace(props.tab, props.lineage);
  switch (face) {
    case "thread":
      return (
        <MessagesSquare
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
          data-testid="thread-tab-mark"
        />
      );
    case "bot":
      return <OwnBotMascot chatId={props.tab.chatId} />;
    case "agent":
      return props.worker;
    case null:
      return props.fallback;
  }
}

/**
 * A chat of the open task where a list or a chip names it (the @-menu, a
 * mention chip, the Send to agent roster, a tab's drag chip): a bot's mascot,
 * a thread's mark, an agent's worker mark, the marks its tab wears without
 * the tab's live status. `fallback` is the surface's own icon, for a chat the
 * task does not place or with no task open.
 */
export function TaskChatMark(props: {
  readonly chatId: string;
  readonly className: string;
  readonly fallback: ReactNode;
}): ReactNode {
  const face = useTaskChatFace(
    { chatId: props.chatId, ownerUserId: null },
    true,
  );
  switch (face) {
    case "thread":
      return (
        <MessagesSquare
          className={cn("shrink-0 text-muted-foreground", props.className)}
          aria-hidden
          data-testid="thread-mark"
        />
      );
    case "bot":
      return <OwnBotMascot chatId={props.chatId} />;
    case "agent":
      return <WorkerMark className={props.className} />;
    case null:
      return props.fallback;
  }
}

/** A bot's own mascot, in its own look. */
function OwnBotMascot(props: { readonly chatId: string }): ReactNode {
  const appearance = useEpicStore(
    (state) => chatRow(state.chats.byId, props.chatId)?.appearance ?? null,
  );
  return <BotMascot chatId={props.chatId} appearance={appearance} />;
}
