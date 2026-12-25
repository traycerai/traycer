import { useMemo, useRef, type ReactNode } from "react";
import { ChevronDown, MessageSquareShare } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  recipientsInBotOrder,
  type Recipient,
} from "@/components/task-bots/recipients";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { useLastUsedChatId } from "@/components/task-bots/use-send-to-recipients";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ButtonGroup } from "@/components/ui/button-group";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface SendToButtonProps {
  readonly epicId: string;
  /**
   * In the task panel's order before Bots orders (`taskRecipients`); the list
   * draws them in the person's order.
   */
  readonly recipients: ReadonlyArray<Recipient>;
  /** Whom the main part names and sends to; `null` when none can receive. */
  readonly sendTo: Recipient | null;
  /** The words before the recipient: "Send to", or "Send 3 to". */
  readonly verb: string;
  readonly onSend: (chatId: string) => void;
  /** Starts a new bot with the content; `null` where the surface cannot. */
  readonly onNewBot: (() => void) | null;
  /** `outline` where the button floats over content, `ghost` in a bar. */
  readonly variant: "ghost" | "outline";
  readonly disabled: boolean;
  /** A send is under way: the main part shows it and both parts wait. */
  readonly pending: boolean;
  /** Told when the list opens and closes; `null` where nothing needs to know. */
  readonly onMenuOpenChange: ((open: boolean) => void) | null;
  /**
   * The list has left the screen, after its exit animation: later than
   * `onMenuOpenChange(false)`. A caller that screenshots the window after a
   * pick waits for this, or the fading list is in the picture.
   */
  readonly onMenuClosed: (() => void) | null;
  /**
   * Where the list is drawn, for a bar that hides when focus leaves it (the
   * editor's selection bubble); `null` draws it over the page.
   */
  readonly menuContainer: HTMLElement | null;
}

/**
 * Send to, wherever a selection or a comment can go to a bot: one click sends
 * to the recipient the main part names, and the arrow lists every recipient
 * with "New bot" at the foot. With no recipient that can receive, the main
 * part is "New bot" itself. The assistant task holds one bot, so nothing here
 * makes another.
 *
 * The list is non-modal: a modal menu writes overflow and padding onto
 * `<body>` for its scroll lock, and a layout change that reaches a terminal
 * pane refits the terminal, which drops the very selection being sent.
 */
export function SendToButton(props: SendToButtonProps): ReactNode {
  const { sendTo } = props;
  const assistantTask = useIsAssistantTask(props.epicId);
  const onNewBot = assistantTask ? null : props.onNewBot;
  const lastUsedChatId = useLastUsedChatId(props.epicId);
  const order = useTaskBotOrder(props.epicId);
  const listed = useMemo(
    () => recipientsInBotOrder(props.recipients, order),
    [order, props.recipients],
  );
  const busy = props.disabled || props.pending;
  // A pick from the list takes the person to the chat it sent to, so the list
  // must not hand focus back to the arrow as it leaves; Escape and a click
  // away still do.
  const pickedRef = useRef(false);
  const pick = (send: () => void): void => {
    pickedRef.current = true;
    send();
  };
  return (
    // In a narrow place the main part gives up its width and the arrow keeps
    // its own; the main part clips what no longer fits rather than painting
    // over its neighbours.
    <ButtonGroup className="min-w-0 max-w-full">
      {/* A shortened name can still be read in full on hover. */}
      <TooltipWrapper
        label={sendTo === null ? null : `${props.verb} ${sendTo.title}`}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant={props.variant}
          size="sm"
          className="min-w-0 shrink justify-start overflow-hidden"
          disabled={busy || (sendTo === null && onNewBot === null)}
          // A press must not take focus from what it sends: the editor's
          // selection bar and a canvas selection go when their surface blurs.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (sendTo !== null) props.onSend(sendTo.chatId);
            else onNewBot?.();
          }}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <MessageSquareShare aria-hidden="true" />
          )}
          <MainPartLabel
            sendTo={sendTo}
            verb={props.verb}
            assistantTask={assistantTask}
          />
        </Button>
      </TooltipWrapper>
      <DropdownMenu
        modal={false}
        onOpenChange={props.onMenuOpenChange ?? undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={props.variant}
            size="icon-sm"
            aria-label="Choose who to send to"
            disabled={
              busy || (props.recipients.length === 0 && onNewBot === null)
            }
          >
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          container={props.menuContainer}
          className="flex w-max min-w-[min(90vw,14rem)] max-w-[min(90vw,20rem)] flex-col overflow-y-hidden"
          // Radix runs this from the content's unmount, after its exit.
          onCloseAutoFocus={(event) => {
            if (pickedRef.current) event.preventDefault();
            pickedRef.current = false;
            props.onMenuClosed?.();
          }}
        >
          {props.recipients.length > 0 ? (
            // The rows scroll and the footer stays: a short pane shrinks the
            // list rather than pushing "New bot" out of view.
            <div className="max-h-[40vh] min-h-0 flex-1 overflow-y-auto">
              {listed.map((recipient) => (
                <RecipientItem
                  key={recipient.chatId}
                  recipient={recipient}
                  lastUsed={recipient.chatId === lastUsedChatId}
                  onSend={(chatId) => pick(() => props.onSend(chatId))}
                />
              ))}
            </div>
          ) : null}
          {props.recipients.length > 0 && onNewBot !== null ? (
            <DropdownMenuSeparator className="shrink-0" />
          ) : null}
          {onNewBot === null ? null : (
            <DropdownMenuItem
              className="shrink-0"
              onSelect={() => pick(onNewBot)}
            >
              New bot
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

/** Whom the main part sends to or, with no recipient, what a press does. */
function MainPartLabel(props: {
  readonly sendTo: Recipient | null;
  readonly verb: string;
  readonly assistantTask: boolean;
}): ReactNode {
  const { sendTo, verb } = props;
  if (sendTo === null) return props.assistantTask ? verb : "New bot";
  return (
    <>
      {/* Only the name shrinks; the words, icon and mark stay whole. Narrower
          still, the button clips from its end (its content starts at its left
          edge), so the icon is clipped last. */}
      <span className="shrink-0">{verb}</span>
      {/* Not drawn between flex items, but read: the button's name is
          "Send to <name>", not one run-on word. */}{" "}
      <RecipientMark recipient={sendTo} />
      <span className="min-w-0 shrink-100 truncate">{sendTo.title}</span>
    </>
  );
}

/**
 * One recipient in the list, a thread indented under its bot. One that cannot
 * receive is shown greyed with the reason rather than hidden: the person can
 * see the bot in the task panel and would otherwise wonder where it went.
 */
function RecipientItem(props: {
  readonly recipient: Recipient;
  readonly lastUsed: boolean;
  readonly onSend: (chatId: string) => void;
}): ReactNode {
  const { recipient } = props;
  const meta = recipientMeta(recipient, props.lastUsed);
  return (
    <DropdownMenuItem
      // The row indents on the attribute's presence, so a bot passes none.
      inset={recipient.kind === "thread" ? true : undefined}
      disabled={!recipient.canReceive}
      onSelect={() => props.onSend(recipient.chatId)}
    >
      <RecipientMark recipient={recipient} />
      <span className="min-w-0 flex-1 truncate">{recipient.title}</span>
      {meta === null ? null : (
        <span className="shrink-0 text-ui-xs text-muted-foreground">
          {meta}
        </span>
      )}
    </DropdownMenuItem>
  );
}

/** Why a row cannot be picked outranks its being the last used. */
function recipientMeta(recipient: Recipient, lastUsed: boolean): string | null {
  if (!recipient.canReceive) return "On a different host";
  return lastUsed ? "Last used" : null;
}

function RecipientMark(props: { readonly recipient: Recipient }): ReactNode {
  const { recipient } = props;
  return recipient.kind === "bot" ? (
    <BotMascot
      chatId={recipient.chatId}
      appearance={recipient.appearance}
      taskId={null}
      size="xs"
    />
  ) : (
    <ThreadMark className="size-4" />
  );
}
