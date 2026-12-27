import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  currentTaskBot,
  messageBotTargets,
  taskChatMention,
  type MessageBotTargets,
} from "@/components/task-bots/message-bot-about-chat";
import { personCanWriteIn } from "@/components/task-bots/recipients";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { openBotTab } from "@/components/task-bots/task-panel/task-panel-open";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { requestComposerMention } from "@/lib/composer/composer-mention-request";
import { subscribeHostOlderThanDataRefusal } from "@/lib/chats/host-older-than-data-refusals";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * Beside the notice of a chat that takes no person's message: "Message <bot>"
 * opens the bot the chat belongs to and leaves the chat's chip for that bot's
 * message box, which adds it at the end of its draft once it shows and can be
 * written in. The caret opens a menu of the task's other bots to do the same
 * in. Nothing where the person has no bot in the task to message, or where
 * the task holds no record of the chat to mention.
 */
export function MessageBotButton(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  const { epicId, chatId } = props;
  const handle = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const { targets, refresh } = useMessageBotTargets(
    handle,
    epicId,
    chatId,
    sessionHostId,
  );
  // The menu's pick, run once the menu is gone: while it is open the rest of
  // the page is hidden from focus, so the bot's message box could not take
  // the caret. Until the menu's own close has run, a pick also keeps that
  // close from handing focus back to the caret, whichever of the two comes
  // first (the menu's exit animation can hold its close back).
  const pickedRef = useRef<string | null>(null);
  const keepFocusOnCloseRef = useRef(false);
  const pickTimerRef = useRef<number | null>(null);
  const runPickRef = useRef<(botId: string) => void>(() => undefined);
  const runPick = useCallback((): void => {
    if (pickTimerRef.current !== null) {
      window.clearTimeout(pickTimerRef.current);
      pickTimerRef.current = null;
    }
    const botId = pickedRef.current;
    if (botId === null) return;
    pickedRef.current = null;
    runPickRef.current(botId);
  }, []);
  // Stable, so it hears the menu leave the page and not each re-render.
  const onMenuContent = useCallback(
    (content: HTMLDivElement | null) => {
      // Gone from the page with a pick outstanding: it runs, also where the
      // menu's own close is skipped (its pane lost focus).
      if (content !== null || pickedRef.current === null) return;
      pickTimerRef.current ??= window.setTimeout(runPick, 0);
    },
    [runPick],
  );
  useEffect(
    () => () => {
      pickedRef.current = null;
      if (pickTimerRef.current !== null) {
        window.clearTimeout(pickTimerRef.current);
      }
    },
    [],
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
  useEffect(() => {
    runPickRef.current = message;
  }, [message]);
  // The menu lists the other bots in the person's Bots order; the main button
  // still names the bot the chat belongs to.
  const order = useTaskBotOrder(epicId);
  const others = useMemo(
    () =>
      targets === null
        ? []
        : ownBotsInOrder(targets.others, (bot) => bot.id, order),
    [order, targets],
  );
  if (targets === null) return null;
  return (
    // On a phone, or in a bar narrower than 36rem (a split pane), the
    // sentence keeps the bar's width and the button takes a line of its own
    // under it, at the right.
    <div className="flex shrink-0 justify-end max-md:basis-full @max-[36rem]/read-only-notice:basis-full">
      <ButtonGroup data-testid="message-bot-button">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="message-bot-primary"
          onClick={() => {
            message(targets.primary.id);
          }}
        >
          <BotMascot
            chatId={targets.primary.id}
            appearance={targets.primary.appearance ?? null}
            taskId={null}
            size="xs"
          />
          <span className="max-w-48 truncate">
            {messageLabel(targets.primary)}
          </span>
        </Button>
        {others.length === 0 ? null : (
          <DropdownMenu
            onOpenChange={(open) => {
              if (!open) return;
              pickedRef.current = null;
              keepFocusOnCloseRef.current = false;
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Message another bot"
                data-testid="message-bot-more"
              >
                <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-[min(90vw,16rem)]"
              data-testid="message-bot-menu"
              ref={onMenuContent}
              onCloseAutoFocus={(event) => {
                // A pick takes the caret to the bot's message box; Escape
                // and a click away return it to the caret.
                if (keepFocusOnCloseRef.current) event.preventDefault();
                keepFocusOnCloseRef.current = false;
                runPick();
              }}
            >
              <DropdownMenuLabel>Message another bot</DropdownMenuLabel>
              {others.map((bot) => (
                <DropdownMenuItem
                  key={bot.id}
                  data-testid="message-bot-menu-item"
                  data-chat-id={bot.id}
                  onSelect={() => {
                    pickedRef.current = bot.id;
                    keepFocusOnCloseRef.current = true;
                  }}
                >
                  <BotMascot
                    chatId={bot.id}
                    appearance={bot.appearance ?? null}
                    taskId={null}
                    size="xs"
                  />
                  <span className="min-w-0 truncate">
                    {displayTitle(bot.title, "bot")}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ButtonGroup>
    </div>
  );
}

function messageLabel(bot: TaskChatRow): string {
  return `Message ${displayTitle(bot.title, "bot")}`;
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
        // Its computer made a worker of it before the list did: whose it is
        // now comes with the list.
        const listed = chatTitleKindIn(state, chatId);
        if (listed === "bot" || listed === "thread") return null;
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
