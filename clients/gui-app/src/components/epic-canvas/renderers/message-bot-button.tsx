import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { displayTitle } from "@/lib/display-title";
import { useMessageBotAction } from "./use-message-bot";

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
  const { targets, message } = useMessageBotAction(epicId, chatId);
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
  );
}

function messageLabel(bot: TaskChatRow): string {
  return `Message ${displayTitle(bot.title, "bot")}`;
}
