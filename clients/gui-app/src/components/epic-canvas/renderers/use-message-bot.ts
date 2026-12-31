import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  currentTaskBot,
  messageBotTargets,
  taskChatMention,
  type MessageBotTargets,
} from "@/components/task-bots/message-bot-about-chat";
import { personCanWriteIn } from "@/components/task-bots/recipients";
import { openBotTab } from "@/components/task-bots/task-panel/task-panel-open";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { requestComposerMention } from "@/lib/composer/composer-mention-request";
import { subscribeHostOlderThanDataRefusal } from "@/lib/chats/host-older-than-data-refusals";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/** What "Message <bot>" of one chat names and does. */
interface MessageBot {
  readonly title: string;
  readonly message: () => void;
}

/**
 * "Message <bot>" for the chat `chatId` of the open task: the shown title of
 * the bot it belongs to, and what a press on it does. `null` where
 * `MessageBotButton` shows nothing.
 */
export function useMessageBot(
  epicId: string,
  chatId: string,
): MessageBot | null {
  const { targets, message } = useMessageBotAction(epicId, chatId);
  if (targets === null) return null;
  const { primary } = targets;
  return {
    title: displayTitle(primary.title, "bot"),
    message: () => {
      message(primary.id);
    },
  };
}

/** The bots `MessageBotButton` offers, and messaging one of them. */
export function useMessageBotAction(
  epicId: string,
  chatId: string,
): {
  readonly targets: MessageBotTargets | null;
  readonly message: (botId: string) => void;
} {
  const handle = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const { targets, refresh } = useMessageBotTargets(
    handle,
    epicId,
    chatId,
    sessionHostId,
  );
  // Read again when it runs: a bot no longer in the list (archived, moving,
  // no longer the person's, or now opening only as a read-only copy while the
  // menu closed) is not opened.
  const message = useCallback(
    (botId: string): void => {
      if (handle === null || sessionHostId === null) return;
      const state = handle.store.getState();
      const bot = currentTaskBot(state, botId);
      const mention = taskChatMention(state, epicId, chatId);
      if (
        bot === null ||
        mention === null ||
        !personCanWriteIn(state, bot, sessionHostId)
      ) {
        // The bot is no longer one to message: show what is offered now.
        refresh();
        return;
      }
      requestComposerMention({ epicId, chatId: bot.id }, mention);
      openBotTab(epicId, bot, sessionHostId, null);
    },
    [chatId, epicId, handle, refresh, sessionHostId],
  );
  return { targets, message };
}

/**
 * {@link messageBotTargets} for the open task, as it changes, over the bots
 * {@link personCanWriteIn} admits; `null` also while the task holds no record
 * of `chatId`, whose chip could not be built, or no session host is known.
 * Read again when the task's chats change, when a bot's computer is found to
 * refuse the task's store or no longer does, when the task's tabs change, and
 * on `refresh`.
 */
function useMessageBotTargets(
  handle: OpenEpicStoreHandle | null,
  taskId: string,
  chatId: string,
  sessionHostId: string | null,
): {
  readonly targets: MessageBotTargets | null;
  readonly refresh: () => void;
} {
  const chats = useTaskSlice(handle, selectChats);
  const chatMigration = useTaskSlice(handle, selectChatMigration);
  const hostKey = useMemo(() => {
    if (chats === null || sessionHostId === null) return "";
    const hostIds = new Set(
      chats.allIds.flatMap((id) => {
        const chat = chatRow(chats.byId, id);
        return chat === null ? [] : [chat.hostId ?? sessionHostId];
      }),
    );
    return [...hostIds].sort().join("\n");
  }, [chats, sessionHostId]);
  const manualRefresh = useRef<(() => void) | null>(null);
  const refresh = useCallback(() => manualRefresh.current?.(), []);
  const subscribe = useCallback(
    (listener: () => void) => {
      const hostIds = hostKey.length === 0 ? [] : hostKey.split("\n");
      const unwatch = hostIds.flatMap((hostId) => [
        subscribeHostOlderThanDataRefusal(hostId, taskId, listener),
        subscribeHostRowChanged(hostId, listener),
      ]);
      let tiles = taskTiles(taskId);
      unwatch.push(
        useEpicCanvasStore.subscribe(() => {
          const next = taskTiles(taskId);
          if (next === tiles) return;
          tiles = next;
          listener();
        }),
      );
      manualRefresh.current = listener;
      return () => {
        manualRefresh.current = null;
        for (const stop of unwatch) stop();
      };
    },
    [hostKey, taskId],
  );
  const read = useMemo(
    () =>
      targetReader(() => {
        if (
          chats === null ||
          chatMigration === null ||
          sessionHostId === null
        ) {
          return null;
        }
        if (chatRow(chats.byId, chatId) === null) return null;
        const state = {
          epicId: taskId,
          chats,
          chatMigration,
        };
        return messageBotTargets(state, chatId, (bot) =>
          personCanWriteIn(state, bot, sessionHostId),
        );
      }),
    [chatId, chatMigration, chats, sessionHostId, taskId],
  );
  const targets = useSyncExternalStore(subscribe, read, read);
  return { targets, refresh };
}

// A reader belongs to one immutable set of chat rows and migration state.
// Between their changes only which bots are writable can move.
function targetReader(read: () => MessageBotTargets | null) {
  let previous: MessageBotTargets | null = null;
  return () => {
    const next = read();
    if (
      previous !== null &&
      next !== null &&
      previous.primary.id === next.primary.id &&
      previous.others.length === next.others.length &&
      previous.others.every((bot, index) => bot.id === next.others[index]?.id)
    ) {
      return previous;
    }
    previous = next;
    return next;
  };
}

/** The tabs of the task's header, by identity: where an open published copy is read. */
function taskTiles(taskId: string): object | null {
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.resolveTabIdForEpic(taskId);
  if (tabId === null) return null;
  return canvasStore.canvasByTabId[tabId]?.tilesByInstanceId ?? null;
}

const selectChats = (state: OpenEpicState): OpenEpicState["chats"] =>
  state.chats;
const selectChatMigration = (
  state: OpenEpicState,
): OpenEpicState["chatMigration"] => state.chatMigration;

/** One slice of the open task, re-rendering only when that slice changes. */
function useTaskSlice<T>(
  handle: OpenEpicStoreHandle | null,
  select: (state: OpenEpicState) => T,
): T | null {
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const read = useCallback(
    (): T | null => (handle === null ? null : select(handle.store.getState())),
    [handle, select],
  );
  return useSyncExternalStore(subscribe, read, read);
}
