import {
  hasUnreadNonTerminalFailure,
  terminalFailureTone,
} from "@/components/notifications/notification-indicator-tones";
import {
  needsYouByChat,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  needsYouItemChatId,
  needsYouItemEpicId,
  selectNeedsYouItems,
  type NeedsYouReason,
} from "@/stores/notifications/needs-you-items";
import {
  chatFailureKey,
  notificationIndicatorStateOf,
  selectUnreadLocalChatFailures,
  type HostChatEntity,
  type SurfaceNotificationIndicators,
  type UnreadLocalFailures,
} from "@/stores/notifications/notification-indicator-state";
import type { NeedsYouPrompt } from "@/stores/task-bots/needs-you-prompts";
import { remember } from "../remember";
import type { NotificationFeedState } from "./notifications";
import type { MarksWatch } from "./notifications/marks";

export interface TaskMarks {
  /** Chats with a prompt waiting on the person, and why. */
  readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  /** By the reference's `chatFailureKey(hostId, chatId)`. */
  readonly failures: ReadonlyMap<string, boolean>;
  /** Keyed as `failures`. */
  readonly unreadReplies: ReadonlyMap<string, boolean>;
}

const NO_FLAGS: ReadonlyMap<string, boolean> = new Map();
const NO_NEEDS: ReadonlyMap<string, NeedsYouReason> = new Map();
const NO_LOCAL_FAILURES: UnreadLocalFailures = {
  terminal: false,
  nonTerminal: false,
};

/** Every prompt waiting on the person, whichever task it is in. */
export const promptsOf = remember(
  (
    attention: NotificationFeedState["attention"],
    recent: NotificationFeedState["recent"],
  ): readonly NeedsYouPrompt[] =>
    [attention, recent].flatMap((rows) =>
      selectNeedsYouItems(rows, noTitle).flatMap((item) => {
        const epicId = needsYouItemEpicId(item);
        return epicId === null
          ? []
          : [{ epicId, chatId: needsYouItemChatId(item), reason: item.reason }];
      }),
    ),
);

function noTitle(): null {
  return null;
}

/** The map already held when `next` says the same, so its readers rest. */
function kept<T>(
  last: ReadonlyMap<string, T>,
  next: ReadonlyMap<string, T>,
): ReadonlyMap<string, T> {
  if (last.size !== next.size) return next;
  for (const [key, value] of next) if (last.get(key) !== value) return next;
  return last;
}

/** One task's marks by chat, as the reference's Bots panel reads them. */
export function createTaskMarks(
  taskId: string,
): (
  rows: readonly TaskChatRow[],
  feed: NotificationFeedState,
  marks: MarksWatch | null,
) => TaskMarks {
  let needsYou = NO_NEEDS;
  let failures = NO_FLAGS;
  let unreadReplies = NO_FLAGS;

  const chatsOf = remember((rows: readonly TaskChatRow[]): HostChatEntity[] =>
    rows.flatMap((row) =>
      row.hostId === null
        ? []
        : [{ epicId: taskId, chatId: row.id, originHostId: row.hostId }],
    ),
  );
  const flagsOf = remember(
    (
      chats: readonly HostChatEntity[],
      local: readonly UnreadLocalFailures[],
      indicators: SurfaceNotificationIndicators,
    ) => {
      const failed = new Map<string, boolean>();
      const unread = new Map<string, boolean>();
      chats.forEach((chat, index) => {
        const key = chatFailureKey(chat.originHostId, chat.chatId);
        const state = notificationIndicatorStateOf(
          local[index] ?? NO_LOCAL_FAILURES,
          { epicId: taskId, chatId: chat.chatId },
          chat.originHostId,
          indicators,
        );
        failed.set(
          key,
          hasUnreadNonTerminalFailure(state) ||
            terminalFailureTone(state, "gui") !== null,
        );
        unread.set(key, state.unreadDone);
      });
      return { failed, unread };
    },
  );
  const needsOf = remember((prompts: readonly NeedsYouPrompt[]) =>
    needsYouByChat(prompts, taskId),
  );

  return (rows, feed, marks) => {
    needsYou = kept(needsYou, needsOf(promptsOf(feed.attention, feed.recent)));
    if (marks !== null) {
      const chats = chatsOf(rows);
      marks.setChats(chats.map((chat) => chat.chatId));
      const { failed, unread } = flagsOf(
        chats,
        selectUnreadLocalChatFailures(
          useAppLocalNotificationsStore.getState(),
          chats,
        ),
        marks.read(),
      );
      failures = kept(failures, failed);
      unreadReplies = kept(unreadReplies, unread);
    }
    return { needsYou, failures, unreadReplies };
  };
}
