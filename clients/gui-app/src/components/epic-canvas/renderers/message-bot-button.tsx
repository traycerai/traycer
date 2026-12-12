import {
  useCallback,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  messageBotTargets,
  taskBotRows,
  taskChatMentionNode,
  type MessageBotTargets,
} from "@/components/task-bots/message-bot-about-chat";
import { botTakesMessageNow } from "@/components/task-bots/message-bot-reach";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { openBotWithMention } from "@/components/task-bots/task-panel/task-panel-open";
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
import { subscribeHostOlderThanDataRefusal } from "@/lib/chats/host-older-than-data-refusals";
import { displayTitle } from "@/lib/display-title";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * Beside the notice of a chat that takes no person's message: "Message <bot>"
 * opens the bot the chat belongs to with the chat's chip at the end of its
 * message box, and the caret opens a menu of the task's other bots to do the
 * same in. Nothing where the person has no bot in the task whose message box
 * would take it, or where the task holds no record of the chat to mention.
 */
export function MessageBotButton(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  const { epicId, chatId } = props;
  const handle = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const targets = useMessageBotTargets(handle, epicId, chatId, sessionHostId);
  // A bot that stopped taking messages since the last render is read again.
  const [, reread] = useReducer((count: number) => count + 1, 0);
  // The menu's pick, run once the menu is gone: while it is open the rest of
  // the page is hidden from focus, so the bot's message box could not take
  // the caret. Until the menu's own close has run, a pick also keeps that
  // close from handing focus back to the caret, whichever of the two comes
  // first (the menu's exit animation can hold its close back).
  const pickedRef = useRef<(() => boolean) | null>(null);
  const keepFocusOnCloseRef = useRef(false);
  const caretRef = useRef<HTMLButtonElement | null>(null);
  const runPick = useCallback((): void => {
    const pick = pickedRef.current;
    if (pick === null) return;
    pickedRef.current = null;
    if (!pick()) caretRef.current?.focus();
  }, []);
  // Stable, so it hears the menu leave the page and not each re-render.
  const onMenuContent = useCallback(
    (content: HTMLDivElement | null) => {
      // Gone from the page: a pick runs, also where the menu's own close is
      // skipped (its pane lost focus).
      if (content === null) window.setTimeout(runPick, 0);
    },
    [runPick],
  );
  if (handle === null || sessionHostId === null || targets === null) {
    return null;
  }
  const message = (bot: TaskChatRow): boolean => {
    const mention = taskChatMentionNode(
      handle.store.getState(),
      epicId,
      chatId,
    );
    const opened =
      mention !== null &&
      openBotWithMention(epicId, bot, sessionHostId, mention);
    if (!opened) reread();
    return opened;
  };
  return (
    // On a phone the sentence keeps the bar's width and the button takes a
    // line of its own under it, at the right.
    <div className="flex shrink-0 justify-end max-md:basis-full">
      <ButtonGroup data-testid="message-bot-button">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="message-bot-primary"
          onClick={() => {
            message(targets.primary);
          }}
        >
          <BotMascot
            chatId={targets.primary.id}
            appearance={targets.primary.appearance ?? null}
            size="xs"
          />
          <span className="max-w-48 truncate">
            {messageLabel(targets.primary)}
          </span>
        </Button>
        {targets.others.length === 0 ? null : (
          <DropdownMenu
            onOpenChange={(open) => {
              if (!open) return;
              pickedRef.current = null;
              keepFocusOnCloseRef.current = false;
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                ref={caretRef}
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
              {targets.others.map((bot) => (
                <DropdownMenuItem
                  key={bot.id}
                  data-testid="message-bot-menu-item"
                  data-chat-id={bot.id}
                  onSelect={() => {
                    pickedRef.current = () => message(bot);
                    keepFocusOnCloseRef.current = true;
                  }}
                >
                  <BotMascot
                    chatId={bot.id}
                    appearance={bot.appearance ?? null}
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
 * whose message box takes a message now ({@link botTakesMessageNow}); `null`
 * also while the task holds no record of `chatId`, whose chip could not be
 * built. Read again when the task's records change, a computer's handshake
 * or version changes, a computer is found to refuse the task's store, a tab
 * opens or closes, or an open bot's own host answers about a person's write.
 */
function useMessageBotTargets(
  handle: OpenEpicStoreHandle | null,
  taskId: string,
  chatId: string,
  sessionHostId: string | null,
): MessageBotTargets | null {
  const subscribeState = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const getState = useCallback(
    (): OpenEpicState | null =>
      handle === null ? null : handle.store.getState(),
    [handle],
  );
  const state = useSyncExternalStore(subscribeState, getState, getState);
  const subscribeReach = useCallback(
    (onChange: () => void) =>
      handle === null
        ? () => undefined
        : watchBotReach(handle, taskId, sessionHostId, onChange),
    [handle, sessionHostId, taskId],
  );
  const getReach = useCallback(
    (): string =>
      handle === null || sessionHostId === null
        ? ""
        : taskBotRows(handle.store.getState())
            .filter((bot) => botTakesMessageNow(taskId, bot, sessionHostId))
            .map((bot) => bot.id)
            .join("\n"),
    [handle, sessionHostId, taskId],
  );
  const reach = useSyncExternalStore(subscribeReach, getReach, getReach);
  const chats = state?.chats ?? null;
  const artifacts = state?.artifacts ?? null;
  const deletedArtifacts = state?.deletedArtifacts ?? null;
  return useMemo(() => {
    if (chats === null || artifacts === null || deletedArtifacts === null) {
      return null;
    }
    if (chatRow(chats.byId, chatId) === null) return null;
    const writable = new Set(reach.length === 0 ? [] : reach.split("\n"));
    return messageBotTargets(
      { chats, artifacts, deletedArtifacts },
      chatId,
      (bot) => writable.has(bot.id),
    );
  }, [artifacts, chatId, chats, deletedArtifacts, reach]);
}

/**
 * Calls `onChange` on anything {@link botTakesMessageNow} reads for the task's
 * bots. The per-computer and per-session watches follow the bots and the open
 * sessions as they change.
 */
function watchBotReach(
  handle: OpenEpicStoreHandle,
  taskId: string,
  sessionHostId: string | null,
  onChange: () => void,
): () => void {
  let perBot: Array<() => void> = [];
  const unwatchBots = (): void => {
    for (const unwatch of perBot) unwatch();
    perBot = [];
  };
  const watchBots = (): void => {
    unwatchBots();
    const bots = taskBotRows(handle.store.getState());
    const hostIds = new Set<string>();
    for (const bot of bots) {
      const hostId = bot.hostId ?? sessionHostId;
      if (hostId === null) continue;
      hostIds.add(hostId);
      const session = getChatSessionRegistry().peek(taskId, bot.id, hostId);
      if (session !== null) {
        perBot.push(
          session.store.subscribe((next, previous) => {
            if (next.personWrite !== previous.personWrite) onChange();
          }),
        );
      }
    }
    for (const hostId of hostIds) {
      perBot.push(subscribeHostOlderThanDataRefusal(hostId, taskId, onChange));
      perBot.push(subscribeHostRowChanged(hostId, onChange));
    }
  };
  const rewatch = (): void => {
    watchBots();
    onChange();
  };
  watchBots();
  const unwatchTask = handle.store.subscribe(rewatch);
  const unwatchSessions = getChatSessionRegistry().subscribe(rewatch);
  const unwatchManifests = subscribeNegotiatedManifests(onChange);
  const unwatchTabs = useEpicCanvasStore.subscribe(onChange);
  return () => {
    unwatchTask();
    unwatchSessions();
    unwatchManifests();
    unwatchTabs();
    unwatchBots();
  };
}
