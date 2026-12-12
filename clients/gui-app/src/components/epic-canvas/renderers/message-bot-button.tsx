import {
  useCallback,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  messageBotTargets,
  taskChatMentionNode,
  type MessageBotTargets,
} from "@/components/task-bots/message-bot-about-chat";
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
import {
  chatPowersIn,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * Beside the notice of a chat that takes no person's message: "Message <bot>"
 * opens the bot the chat belongs to with the chat's chip at the end of its
 * message box, and the caret opens a menu of the task's other bots to do the
 * same in. Nothing where the person has no bot in the task to write to.
 */
export function MessageBotButton(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  const { epicId, chatId } = props;
  const handle = useMaybeOpenEpicHandle();
  const sessionHostId = useEpicSessionHostId();
  const targets = useMessageBotTargets(handle, chatId, sessionHostId);
  if (handle === null || sessionHostId === null || targets === null) {
    return null;
  }
  const message = (bot: TaskChatRow): void => {
    const mention = taskChatMentionNode(
      handle.store.getState(),
      epicId,
      chatId,
    );
    if (mention === null) return;
    openBotWithMention(epicId, bot, sessionHostId, mention);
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
          <DropdownMenu>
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
            >
              <DropdownMenuLabel>Message another bot</DropdownMenuLabel>
              {targets.others.map((bot) => (
                <DropdownMenuItem
                  key={bot.id}
                  data-testid="message-bot-menu-item"
                  data-chat-id={bot.id}
                  onSelect={() => {
                    message(bot);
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
 * {@link messageBotTargets} for the open task, as it changes: the person's own
 * bots that are not archived and whose chat takes their message now.
 */
function useMessageBotTargets(
  handle: OpenEpicStoreHandle | null,
  chatId: string,
  laneHostId: string | null,
): MessageBotTargets | null {
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const getState = useCallback(
    (): OpenEpicState | null =>
      handle === null ? null : handle.store.getState(),
    [handle],
  );
  const state = useSyncExternalStore(subscribe, getState, getState);
  const chats = state?.chats ?? null;
  const artifacts = state?.artifacts ?? null;
  const deletedArtifacts = state?.deletedArtifacts ?? null;
  const chatMigration = state?.chatMigration ?? null;
  return useMemo(() => {
    if (
      chats === null ||
      artifacts === null ||
      deletedArtifacts === null ||
      chatMigration === null
    ) {
      return null;
    }
    const slices = { chats, artifacts, deletedArtifacts, chatMigration };
    return messageBotTargets(
      slices,
      chatId,
      (bot) =>
        bot.ownedByViewer &&
        chatPowersIn(
          slices,
          { chatId: bot.id, hostId: bot.hostId },
          laneHostId,
          readChatPowersFacts(bot.id, bot.hostId, laneHostId),
        ) === "full",
    );
  }, [artifacts, chatId, chatMigration, chats, deletedArtifacts, laneHostId]);
}
