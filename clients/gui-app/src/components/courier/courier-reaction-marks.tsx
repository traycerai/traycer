import {
  memo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { SmilePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  actionTabIndex,
  useCourierActionLine,
} from "@/components/courier/use-courier-touch-line";
import { isPersonReactionEmoji } from "@traycer/protocol/host/courier/person-reaction";
import { cn } from "@/lib/utils";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import {
  useCourierReactedMessageAuthor,
  useCourierReactions,
  useCourierSendReactions,
  type CourierOtherReaction,
} from "@/components/courier/courier-reactions-context";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import {
  COURIER_REACTION_EMOJI,
  courierReactionName,
  type CourierReactionEmoji,
} from "./courier-reactions";

const PILL =
  "inline-flex h-5 min-w-7 items-center justify-center rounded-full border px-1.5 text-ui-xs leading-none";

/** Someone else's reaction: a picture with a name, not a control. */
const OTHERS_PILL = cn(PILL, "border-border bg-foreground/5");

/** The person's own: filled, so it reads as theirs. */
const OWN_PILL = cn(PILL, "border-primary/40 bg-primary/15 text-foreground");

/** The person's own, still on its way to the host: outlined and faded. */
const OWN_PENDING_PILL = cn(
  PILL,
  "border-dashed border-primary/40 text-foreground opacity-60",
);

/** What a sighted reader and a screen reader are told of someone's reaction. */
function otherReactionLabel(reaction: CourierOtherReaction): string {
  return `${reaction.name ?? "Someone"} reacted with ${courierReactionName(reaction.emoji)}`;
}

/**
 * A pill with nothing to press: its name is in the page (`aria-label`), never
 * only in a hover. Whatever else it is given (a tooltip trigger's handlers,
 * ref and state) lands on the pill itself.
 */
function ReactionPicture(
  props: Omit<ComponentProps<"span">, "children" | "role"> & {
    readonly emoji: CourierReactionEmoji;
    readonly label: string;
    readonly testId: string;
  },
): ReactNode {
  const { emoji, label, testId, className, ...rest } = props;
  return (
    <span
      {...rest}
      role="img"
      aria-label={label}
      data-testid={testId}
      className={className}
    >
      <span aria-hidden>{emoji}</span>
    </span>
  );
}

/**
 * The bot's reaction under the person's bubble, on the bubble's side (the
 * column's own alignment: the viewer's on the right, a teammate's on the
 * left): emoji only, named for a screen reader. Draws nothing, and takes no room, without
 * one.
 */
export function CourierBotReactionMark(props: {
  readonly emoji: CourierReactionEmoji | null;
  readonly botName: string;
}): ReactNode {
  if (props.emoji === null) return null;
  return (
    <div
      data-testid="courier-bot-reactions"
      className="mt-1 flex max-w-[86%] min-w-0"
    >
      <ReactionPicture
        emoji={props.emoji}
        label={`${props.botName} reacted with ${courierReactionName(props.emoji)}`}
        className={OTHERS_PILL}
        testId="courier-bot-reaction"
      />
    </div>
  );
}

/**
 * The people's reactions under a bot's bubble, on its side: the viewer's own
 * first, filled (outlined and faded while it is on its way), and a button that
 * takes it back where they may react (`onRemove`, given the pressed pill),
 * then each other person's as a picture named for who left it, in its label
 * and in a hover. Draws nothing, and takes no room, without one.
 */
export function CourierPersonReactionMarks(props: {
  readonly own: CourierReactionEmoji | null;
  readonly ownPending: boolean;
  readonly others: ReadonlyArray<CourierOtherReaction>;
  readonly onRemove: ((pressed: HTMLElement) => void) | null;
}): ReactNode {
  const { own, ownPending, others, onRemove } = props;
  if (own === null && others.length === 0) return null;
  return (
    <div
      data-testid="courier-person-reactions"
      className="flex max-w-[86%] min-w-0 flex-wrap items-center gap-1 self-start"
    >
      {own === null ? null : (
        <OwnReaction emoji={own} pending={ownPending} onRemove={onRemove} />
      )}
      {others.map((reaction) => (
        <TooltipWrapper
          key={reaction.userId}
          label={otherReactionLabel(reaction)}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <ReactionPicture
            emoji={reaction.emoji}
            label={otherReactionLabel(reaction)}
            className={cn(
              OTHERS_PILL,
              // Above the viewer's own pill's touch area, which may reach
              // under it from the row before: a tap on this emoji is never a
              // tap on Remove.
              "relative z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            )}
            testId="courier-other-reaction"
            // Reachable by keyboard, so the hover naming who reacted opens
            // on focus too.
            tabIndex={0}
          />
        </TooltipWrapper>
      ))}
    </div>
  );
}

/** The viewer's own reaction: a button that takes it back, or a picture. */
function OwnReaction(props: {
  readonly emoji: CourierReactionEmoji;
  readonly pending: boolean;
  readonly onRemove: ((pressed: HTMLElement) => void) | null;
}): ReactNode {
  const { emoji, pending, onRemove } = props;
  const said = `You reacted with ${courierReactionName(emoji)}${pending ? ", sending" : ""}`;
  const className = pending ? OWN_PENDING_PILL : OWN_PILL;
  if (onRemove === null) {
    return (
      <ReactionPicture
        emoji={emoji}
        label={said}
        className={className}
        testId="courier-person-reaction"
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={`${said}. Remove`}
      aria-pressed
      data-testid="courier-person-reaction"
      data-pending={pending ? "true" : undefined}
      onClick={(event) => {
        onRemove(event.currentTarget);
      }}
      className={cn(
        className,
        // On touch the pill keeps its size; a hit area around it takes the tap,
        // taller than the pill but no wider than half the gap to the next one.
        "relative cursor-pointer transition-colors hover:bg-primary/25 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:after:absolute pointer-coarse:after:-inset-x-0.5 pointer-coarse:after:-inset-y-3 pointer-coarse:after:content-['']",
      )}
    >
      <span aria-hidden>{emoji}</span>
    </button>
  );
}

/** Marks a bubble's React button, so taking a reaction back can focus it. */
const REACT_TRIGGER_ATTRIBUTE = "data-courier-react-trigger";

/**
 * The React button of the bubble whose send is `blockId`, nearest `from`: the
 * closest enclosing element that holds one, so another tile drawing the same
 * chat is never reached.
 */
function nearestReactTrigger(
  from: HTMLElement,
  blockId: string,
): HTMLElement | null {
  const selector = `[${REACT_TRIGGER_ATTRIBUTE}="${CSS.escape(blockId)}"]`;
  for (
    let scope = from.parentElement;
    scope !== null;
    scope = scope.parentElement
  ) {
    const trigger = scope.querySelector<HTMLElement>(selector);
    if (trigger !== null) return trigger;
  }
  return null;
}

/**
 * React buttons being handed the focus back after a reaction changed: after a
 * pick in the menu, or the person's own pill taken away. Their label stays
 * shut for that focus: it was the app's doing, not the person pointing at or
 * tabbing to the button, and the label would sit over the bubble saying what
 * they just used. A hover or a key's focus afterwards still opens it.
 */
const focusReturning = new WeakSet<HTMLElement>();

function returnFocusTo(trigger: HTMLElement): void {
  focusReturning.add(trigger);
  try {
    trigger.focus();
  } finally {
    focusReturning.delete(trigger);
  }
}

/**
 * React, in a bot's bubble's actions after Reply: the set as a menu, one named
 * row each, the reaction already left marked as the current choice. Picking
 * another replaces it; picking the current one again, or Remove reaction,
 * takes it back. Sized and named like the line's other buttons.
 */
export function CourierReactionPicker(props: {
  /** The bot's send the bubble draws, which names this button for focus. */
  readonly blockId: string;
  readonly current: CourierReactionEmoji | null;
  readonly onPick: (emoji: CourierReactionEmoji | null) => void;
}): ReactNode {
  const { size, tooltipBoundary } = useCourierActionLine();
  const { blockId, current, onPick } = props;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const picked = useRef(false);
  const [labelOpen, setLabelOpen] = useState(false);
  // One opening sends at most once: a second click or Enter while the menu
  // closes would otherwise send again and undo the first (set, then clear).
  const choose = (emoji: CourierReactionEmoji | null): void => {
    if (picked.current) return;
    picked.current = true;
    onPick(emoji);
  };
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) picked.current = false;
      }}
    >
      <TooltipWrapper
        label="React"
        side="top"
        sideOffset={undefined}
        align={undefined}
        collisionBoundary={tooltipBoundary}
        open={labelOpen}
        onOpenChange={(next) => {
          const trigger = buttonRef.current;
          if (next && trigger !== null && focusReturning.has(trigger)) return;
          setLabelOpen(next);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={buttonRef}
            type="button"
            variant="ghost"
            size={size}
            tabIndex={actionTabIndex(size)}
            aria-label="React"
            data-courier-react-trigger={blockId}
          >
            <SmilePlus className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        align="start"
        aria-label="Reactions"
        onCloseAutoFocus={(event) => {
          const trigger = buttonRef.current;
          if (!picked.current || trigger === null) return;
          picked.current = false;
          event.preventDefault();
          returnFocusTo(trigger);
        }}
      >
        <DropdownMenuRadioGroup value={current ?? ""}>
          {COURIER_REACTION_EMOJI.map((emoji) => (
            <DropdownMenuRadioItem
              key={emoji}
              value={emoji}
              data-testid="courier-reaction-choice"
              onSelect={() => {
                choose(emoji === current ? null : emoji);
              }}
            >
              <span aria-hidden>{emoji}</span>
              <span className="whitespace-nowrap">
                {capitalized(courierReactionName(emoji))}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {current === null ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="courier-reaction-remove"
              onSelect={() => {
                choose(null);
              }}
            >
              Remove reaction
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A reaction in the Detailed view: one plain line where the call sits or under
 * the bot's message, in the small muted text the person's messages carry under
 * them there, never a card and never a typed bubble. `emoji` null is a
 * reaction taken back.
 */
export function CourierReactionLine(props: {
  /** Who reacted to what, before the emoji: "Reacted to your message with". */
  readonly lead: string;
  /** Said instead, when the reaction was taken back. */
  readonly cleared: string;
  readonly emoji: CourierReactionEmoji | null;
}): ReactNode {
  return (
    <p
      data-testid="courier-reaction-line"
      className="m-0 flex items-center gap-1 text-ui-xs leading-5 text-muted-foreground"
    >
      <span>{props.emoji === null ? props.cleared : props.lead}</span>
      {props.emoji === null ? null : (
        <span role="img" aria-label={courierReactionName(props.emoji)}>
          {props.emoji}
        </span>
      )}
    </p>
  );
}

/**
 * The bot's `traycer_react` call in the Detailed view, in place of its card,
 * saying whose message it reacted to (`messageId`). A reaction with an emoji
 * outside the six this app draws (a newer client's, or a malformed one) draws
 * nothing at all.
 */
export function CourierBotReactionCallLine(props: {
  readonly messageId: string;
  readonly emoji: string | null;
}): ReactNode {
  const { emoji } = props;
  const author = useCourierReactedMessageAuthor(props.messageId);
  if (emoji !== null && !isPersonReactionEmoji(emoji)) return null;
  const whose = reactedMessageWords(author);
  return (
    <CourierReactionLine
      lead={`Reacted to ${whose} with`}
      cleared={`Took back its reaction to ${whose}`}
      emoji={emoji}
    />
  );
}

/** The message a bot reacted to, as its line names it. */
function reactedMessageWords(
  author: "viewer" | { readonly name: string | null } | null,
): string {
  if (author === null) return "a message";
  if (author === "viewer") return "your message";
  return author.name === null
    ? "a teammate's message"
    : `${author.name}'s message`;
}

/**
 * The people's reactions to one of the bot's messages in the Detailed view,
 * under the message: the viewer's own, then each other person's.
 */
export function CourierPersonReactionLines(props: {
  readonly own: CourierReactionEmoji | null;
  readonly others: ReadonlyArray<CourierOtherReaction>;
}): ReactNode {
  return (
    <>
      {props.own === null ? null : (
        <CourierReactionLine
          lead="You reacted with"
          cleared=""
          emoji={props.own}
        />
      )}
      {props.others.map((reaction) => (
        <CourierReactionLine
          key={reaction.userId}
          lead={`${reaction.name ?? "Someone"} reacted with`}
          cleared=""
          emoji={reaction.emoji}
        />
      ))}
    </>
  );
}

/**
 * The people's reactions under the bot's send `blockId` in the row being
 * drawn, from the chat's reactions: what a bot's bubble draws under itself,
 * whole, so the bubble holds only this. Memoised, like the bot's mark below: a bubble redraws on every token streamed elsewhere in the
 * list, and these redraw only when the chat's reactions do.
 */
export const CourierSendReactions = memo(function CourierSendReactions(props: {
  readonly blockId: string;
}): ReactNode {
  const { blockId } = props;
  const { own, ownPending, others, pick } = useCourierSendReactions(blockId);
  return (
    <CourierPersonReactionMarks
      own={own}
      ownPending={ownPending}
      others={others}
      onRemove={
        pick === null || own === null
          ? null
          : (pressed) => {
              // The pill goes with the reaction: focus moves to the bubble's
              // React button first, so it never falls to the page.
              const trigger = nearestReactTrigger(pressed, blockId);
              if (trigger !== null) returnFocusTo(trigger);
              pick(null);
            }
      }
    />
  );
});

/**
 * React, for the bot's send `blockId`, in the bubble's actions; or nothing
 * where the person may not react to it.
 */
export const CourierSendReactPicker = memo(
  function CourierSendReactPicker(props: {
    readonly blockId: string;
  }): ReactNode {
    const { own, pick } = useCourierSendReactions(props.blockId);
    if (pick === null) return null;
    return (
      <CourierReactionPicker
        blockId={props.blockId}
        current={own}
        onPick={pick}
      />
    );
  },
);

/**
 * The bot's reaction under the person's message `messageId`, on the bubble's
 * side, in a bot's conversation: what the person's bubble draws under itself,
 * whole. Nothing, and no room, without one.
 */
export const CourierPersonMessageReaction = memo(
  function CourierPersonMessageReaction(props: {
    readonly messageId: string;
  }): ReactNode {
    const courierSkin = useCourierSkin();
    const scope = useCourierChatScope();
    const { reactions } = useCourierReactions();
    if (!courierSkin || scope === null) return null;
    return (
      <CourierBotReactionMark
        emoji={reactions.botReactionByMessageId.get(props.messageId) ?? null}
        botName={scope.botName}
      />
    );
  },
);
