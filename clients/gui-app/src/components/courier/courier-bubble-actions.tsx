import type { ReactNode } from "react";
import {
  Check,
  Copy,
  MessageSquarePlus,
  MessagesSquare,
  MoreHorizontal,
  Reply,
} from "lucide-react";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import {
  useCourierActionSize,
  useCourierTouchLine,
} from "@/components/courier/use-courier-touch-line";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  createBotThread,
  viewersThreadAt,
  type BotThreadAnchor,
} from "@/lib/bots-in-tasks/start-thread";
import { cn } from "@/lib/utils";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";

/** Shown while its bubble is hovered or holds focus or one of its menus is open. */
const OPEN_ON_POINT =
  "pointer-events-none opacity-0 transition-opacity group-hover/courier-bubble:pointer-events-auto group-hover/courier-bubble:opacity-100 group-focus-within/courier-bubble:pointer-events-auto group-focus-within/courier-bubble:opacity-100 has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100";

/**
 * The touch line: no room while its bubble holds no focus and none of its
 * menus is open, and a finger's height while either is. Its buttons stay in
 * the tab order, so tabbing into one opens it. It gives its room back 300ms
 * after the bubble lets go of focus, not at once: a tap on what is drawn under
 * it takes focus as the finger lands, and the item must not move up from under
 * the finger before the tap ends there.
 */
const OPEN_ON_TAP =
  "h-0 overflow-hidden transition-[height,margin-top] delay-300 duration-0 group-focus-within/courier-bubble:mt-0.5 group-focus-within/courier-bubble:h-8 group-focus-within/courier-bubble:overflow-visible group-focus-within/courier-bubble:delay-0 has-data-[state=open]:mt-0.5 has-data-[state=open]:h-8 has-data-[state=open]:overflow-visible has-data-[state=open]:delay-0";

const LINE =
  "flex max-w-full min-w-0 shrink-0 items-center gap-2 px-1 text-ui-xs text-muted-foreground";

/**
 * Where the 24px pill sits on its bubble's bottom edge. `centred` straddles
 * the edge, 12px over the bubble's 13px border and bottom inset, so clear of
 * its last line, and 12px in the gap under it, over no more than the empty top
 * of a card 8px below. `inside` keeps most of it over the bubble and hangs 7px
 * into that gap, clear of the card but over the bottom of the bubble's last
 * line and its time.
 */
const EDGE_PLACEMENTS = {
  centred: "-bottom-3",
  inside: "-bottom-1.75",
} as const;

const EDGE_PLACEMENT: keyof typeof EDGE_PLACEMENTS = "centred";

/**
 * A pill whose row ends 8px under its bubble, a list item that paints nothing
 * outside its own box, rises to hang no lower than that.
 */
const EDGE_IN_GAP = "-bottom-2";

/**
 * The line under a bubble: the bubble's actions, shown while the bubble is
 * hovered or holds focus or one of its menus is open, inside the
 * `group/courier-bubble` element that holds them both. The bubble's time is
 * inside the bubble, so the line shows nothing at rest.
 *
 * Driven by a mouse it is a pill on the bubble's bottom edge, by the corner on
 * the bubble's side, drawn at the `edge`: inside the box that holds just the
 * bubble, which places it. It takes no room, so nothing moves when it shows,
 * and it hangs into the gap under the bubble only as far as `gapOnly` (the
 * bubble's row ends 8px under it) allows. On the touch line
 * ({@link useCourierTouchLine}) it is drawn `below` the bubble and its thread
 * instead, and opens on a tap, in place, growing its row while it is open. A
 * bubble draws both places; each draws only its own.
 */
export function CourierBubbleLine(props: {
  readonly place: "edge" | "below";
  readonly align: "start" | "end";
  readonly gapOnly: boolean;
  readonly actions: ReactNode;
}): ReactNode {
  const touch = useCourierTouchLine();
  if (props.actions === null) return null;
  if (touch !== (props.place === "below")) return null;
  const end = props.align === "end";
  const actions = (
    <div
      data-testid="courier-bubble-actions"
      className={cn("flex items-center gap-0.5", OPEN_ON_POINT)}
    >
      {props.actions}
    </div>
  );
  if (touch) {
    return (
      <div
        data-testid="courier-bubble-line"
        // On touch its actions get a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        className={cn(
          LINE,
          end ? "flex-row-reverse self-end" : "self-start",
          OPEN_ON_TAP,
        )}
      >
        {actions}
      </div>
    );
  }
  return (
    <div
      data-testid="courier-bubble-line"
      className={cn(
        // Its outline drawn inside, so the pill is as tall as its buttons.
        "absolute z-10 flex items-center rounded-full bg-background px-0.5 shadow-xs ring-1 ring-input ring-inset",
        // Clear of the bubble's rounded corner, on its straight edge.
        end ? "right-5" : "left-5",
        props.gapOnly ? EDGE_IN_GAP : EDGE_PLACEMENTS[EDGE_PLACEMENT],
        OPEN_ON_POINT,
      )}
    >
      {actions}
    </div>
  );
}

/**
 * An entry of a bubble's More: copying the bubble's text, with whether a copy
 * just landed. A person's bubble draws Edit after its More, so a second entry,
 * which makes More a menu, has to keep Edit ahead of that menu.
 */
export interface CourierBubbleMoreEntry {
  readonly kind: "copy-text";
  readonly copied: boolean;
  readonly onCopy: () => void;
}

/**
 * The actions on a bubble, the bot's or the person's, for the line under it:
 * reply with a quote that names `author` and carries `quoted`, so the reply's
 * quote leads back to this bubble, start a thread from it or open the one it
 * has, open the message's details as `details` draws them, and the entries
 * of its More.
 */
export function CourierBubbleActions(props: {
  readonly scope: CourierChatScope;
  readonly author: string;
  readonly anchor: BotThreadAnchor;
  readonly quoted: CourierQuotedMessage;
  readonly details: ReactNode;
  readonly more: ReadonlyArray<CourierBubbleMoreEntry>;
}): ReactNode {
  const { scope, anchor } = props;
  const size = useCourierActionSize();
  const hasThread = useEpicStore(
    (s) =>
      viewersThreadAt(s.chats.byId, scope.botChatId, anchor.messageId) !== null,
  );
  return (
    <>
      <BubbleActionButton
        label="Reply"
        size={size}
        onClick={() => {
          setCourierReply(
            { hostId: scope.hostId, chatId: scope.chatId },
            { author: props.author, text: anchor.text, quoted: props.quoted },
          );
          focusIntroComposer(scope.chatId);
        }}
      >
        <Reply className="size-3.5" aria-hidden />
      </BubbleActionButton>
      {scope.canCreateThread ? (
        <BubbleActionButton
          label={hasThread ? "Open thread" : "Create thread"}
          size={size}
          onClick={() => {
            createBotThread(scope.taskId, scope.botChatId, anchor);
          }}
        >
          {/* Touch shows no tooltip, so the icon alone tells opening the
              thread (its own mark) from starting one. */}
          {hasThread ? (
            <MessagesSquare className="size-3.5" aria-hidden />
          ) : (
            <MessageSquarePlus className="size-3.5" aria-hidden />
          )}
        </BubbleActionButton>
      ) : null}
      {props.details}
      <CourierBubbleMore entries={props.more} />
    </>
  );
}

/**
 * A bubble's More on its own. It is all a person's bubble offers while the
 * host has not accepted it: a reply's quote and a thread both point at a
 * message in the conversation, and until it is accepted the message may never
 * be there. With no entries it draws nothing, and an entry that can stand on
 * its own is drawn as its own button in place of a menu that would hold only
 * it.
 */
export function CourierBubbleMore(props: {
  readonly entries: ReadonlyArray<CourierBubbleMoreEntry>;
}): ReactNode {
  const size = useCourierActionSize();
  if (props.entries.length === 0) return null;
  const alone =
    props.entries.length === 1 ? soleEntryButton(props.entries[0], size) : null;
  if (alone !== null) return alone;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="More"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size={size} aria-label="More">
            <MoreHorizontal className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent align="start">
        {props.entries.map((entry) => (
          <MoreMenuItem key={entry.kind} entry={entry} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MoreMenuItem(props: {
  readonly entry: CourierBubbleMoreEntry;
}): ReactNode {
  return (
    <DropdownMenuItem onSelect={props.entry.onCopy}>Copy text</DropdownMenuItem>
  );
}

/** The button an entry is drawn as when it is More's only one. */
function soleEntryButton(
  entry: CourierBubbleMoreEntry,
  size: "icon" | "icon-xs",
): ReactNode {
  return <CopyTextButton entry={entry} size={size} />;
}

/**
 * Copies the bubble's text, showing a check while the copy has just landed,
 * which a status beside it announces.
 */
function CopyTextButton(props: {
  readonly entry: CourierBubbleMoreEntry;
  readonly size: "icon" | "icon-xs";
}): ReactNode {
  return (
    <>
      <BubbleActionButton
        label="Copy text"
        size={props.size}
        onClick={props.entry.onCopy}
      >
        {props.entry.copied ? (
          <Check className="size-3.5" aria-hidden />
        ) : (
          <Copy className="size-3.5" aria-hidden />
        )}
      </BubbleActionButton>
      <span className="sr-only" role="status">
        {props.entry.copied ? "Copied" : ""}
      </span>
    </>
  );
}

export function BubbleActionButton(props: {
  readonly label: string;
  readonly size: "icon" | "icon-xs";
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size={props.size}
        aria-label={props.label}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={props.onClick}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  );
}
