import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  messageBotTargets,
  taskChatMention,
  type MessageBotTargets,
} from "@/components/task-bots/message-bot-about-chat";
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
import { requestComposerMention } from "@/lib/composer/composer-mention-request";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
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
  const targets = useMessageBotTargets(handle, epicId, chatId, sessionHostId);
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
      const now = messageBotTargets(state, chatId, (bot) =>
        botUsable(epicId, bot, sessionHostId),
      );
      const bot =
        now === null
          ? undefined
          : [now.primary, ...now.others].find((row) => row.id === botId);
      const mention = taskChatMention(state, epicId, chatId);
      if (bot === undefined || mention === null) return;
      requestComposerMention({ epicId, chatId: bot.id }, mention);
      openBotTab(epicId, bot, sessionHostId);
    },
    [chatId, epicId, handle, sessionHostId],
  );
  useEffect(() => {
    runPickRef.current = message;
  }, [message]);
  if (targets === null) return null;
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
            message(targets.primary.id);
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
                    pickedRef.current = bot.id;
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

/**
 * A bot "Message <bot>" offers: the person's own, and not one the task opens
 * only as its read-only published copy (the same open decision its tab
 * makes), which has no message box to take the chip.
 */
function botUsable(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): boolean {
  if (!bot.ownedByViewer) return false;
  const ref = taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
  });
  return !isPublishedChatTileRef(ref);
}

function messageLabel(bot: TaskChatRow): string {
  return `Message ${displayTitle(bot.title, "bot")}`;
}

/**
 * {@link messageBotTargets} for the open task, as it changes, over the bots
 * {@link botUsable} admits; `null` also while the task holds no record of
 * `chatId`, whose chip could not be built, or no session host is known.
 */
function useMessageBotTargets(
  handle: OpenEpicStoreHandle | null,
  taskId: string,
  chatId: string,
  sessionHostId: string | null,
): MessageBotTargets | null {
  const chats = useTaskSlice(handle, selectChats);
  const artifacts = useTaskSlice(handle, selectArtifacts);
  const deletedArtifacts = useTaskSlice(handle, selectDeletedArtifacts);
  return useMemo(() => {
    if (
      chats === null ||
      artifacts === null ||
      deletedArtifacts === null ||
      sessionHostId === null
    ) {
      return null;
    }
    if (chatRow(chats.byId, chatId) === null) return null;
    return messageBotTargets(
      { chats, artifacts, deletedArtifacts },
      chatId,
      (bot) => botUsable(taskId, bot, sessionHostId),
    );
  }, [artifacts, chatId, chats, deletedArtifacts, sessionHostId, taskId]);
}

const selectChats = (state: OpenEpicState): OpenEpicState["chats"] =>
  state.chats;
const selectArtifacts = (state: OpenEpicState): OpenEpicState["artifacts"] =>
  state.artifacts;
const selectDeletedArtifacts = (
  state: OpenEpicState,
): OpenEpicState["deletedArtifacts"] => state.deletedArtifacts;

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
