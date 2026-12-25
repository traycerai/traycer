import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import {
  useOpenTaskSessionHandle,
  useResolvedTaskChatMark,
} from "@/components/task-bots/use-task-chat-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { BotMascotSize } from "@/components/task-bots/bot-mascot-frame";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import type { HostNotificationChatSender } from "@traycer/protocol/host/notifications/payloads";
import {
  senderMarkOf,
  type NotificationChat,
} from "@/components/notifications/notification-chat";
import type { NotificationSenderMark } from "@traycer-clients/shared/notifications/feed-delivery";

const EMPTY_CHAT_IDENTITY = {
  chatId: "",
  ownerUserId: null,
  hostId: null,
} as const;

/** What a notification's dot says: it waits on the person, or it failed. */
export type NotificationMarkDotTone = "needs-you" | "failed";

/** The sidebar's amber needs-you dot and red failed pip, at the same 6px. */
const MARK_DOT_TONE_CLASS: Readonly<Record<NotificationMarkDotTone, string>> = {
  "needs-you": "bg-warning",
  failed: "bg-destructive",
};

/**
 * A notification's dot at a chat mark's lower right, on a disc filled with
 * the list's surface so it reads over the mark.
 */
export function NotificationMarkDot(props: {
  readonly tone: NotificationMarkDotTone;
}): ReactNode {
  return (
    <span
      data-testid="notification-mark-dot"
      data-tone={props.tone}
      className="absolute -right-2 -bottom-2 flex size-3 items-center justify-center rounded-full bg-popover"
    >
      <span
        className={cn("size-1.5 rounded-full", MARK_DOT_TONE_CLASS[props.tone])}
      />
    </span>
  );
}

/**
 * A notification's leading mark: its chat's bot mascot, thread mark or
 * worker mark, with `badge` (the notification's dot, or nothing) on its
 * corner, so what happened stays beside who it happened to. The chat's live
 * record decides where this window holds it, else the row's sender.
 * `fallback`, the notification's own glyph at full size, for a notification
 * about no chat and for a chat neither decides.
 */
export function NotificationChatMark(props: {
  readonly chat: NotificationChat | null;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
  readonly mascotSize?: BotMascotSize;
}): ReactNode {
  const handle = useOpenTaskSessionHandle(props.chat?.epicId ?? null);
  const liveMark = useResolvedTaskChatMark(
    props.chat === null ? null : handle,
    props.chat === null
      ? EMPTY_CHAT_IDENTITY
      : {
          chatId: props.chat.chatId,
          ownerUserId: null,
          hostId: props.chat.hostId,
        },
  );
  if (props.chat === null) return props.fallback;
  if (liveMark === null) {
    return (
      <SenderChatMark
        sender={props.chat.sender}
        taskId={props.chat.epicId}
        className={props.className}
        badge={props.badge}
        fallback={props.fallback}
        mascotSize={props.mascotSize}
      />
    );
  }
  return (
    <span
      className="relative inline-flex shrink-0"
      data-testid="notification-chat-mark"
      data-chat-mark={liveMark.kind}
    >
      <ResolvedTaskChatMarkIcon
        mark={liveMark}
        taskId={props.chat.epicId}
        className={props.className}
        fallback={props.fallback}
        mascotSize={props.mascotSize}
      />
      {props.badge}
    </span>
  );
}

/**
 * The mark a row's sender draws, with no live record to read the chat from;
 * `fallback` for a sender that draws none.
 */
function SenderChatMark(props: {
  readonly sender: HostNotificationChatSender | null;
  readonly taskId: string;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
  readonly mascotSize: BotMascotSize | undefined;
}): ReactNode {
  const mark = senderMarkOf(props.sender);
  if (mark === null) return props.fallback;
  return (
    <span
      className="relative inline-flex shrink-0"
      data-testid="notification-chat-mark"
      data-chat-mark={mark.kind}
    >
      <SenderMarkIcon
        mark={mark}
        taskId={props.taskId}
        className={props.className}
        mascotSize={props.mascotSize}
      />
      {props.badge}
    </span>
  );
}

function SenderMarkIcon(props: {
  readonly mark: NotificationSenderMark;
  readonly taskId: string;
  readonly className: string;
  readonly mascotSize: BotMascotSize | undefined;
}): ReactNode {
  switch (props.mark.kind) {
    case "bot":
      return (
        <BotMascot
          chatId={props.mark.botChatId}
          appearance={props.mark.appearance}
          taskId={props.taskId}
          size={props.mascotSize ?? "xs"}
        />
      );
    case "thread":
      return <ThreadMark className={props.className} />;
    case "agent":
      return <WorkerMark className={props.className} />;
  }
}
