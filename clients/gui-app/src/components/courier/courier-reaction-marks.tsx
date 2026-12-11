import type { ReactNode } from "react";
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
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isPersonReactionEmoji } from "@traycer/protocol/host/courier/person-reaction";
import { cn } from "@/lib/utils";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import {
  useCourierReactions,
  useCourierSendReactions,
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
const OTHERS_PILL = cn(PILL, "border-border bg-muted/40");

/** The person's own: filled, so it reads as theirs. */
const OWN_PILL = cn(PILL, "border-primary/40 bg-primary/15 text-foreground");

/**
 * A pill with nothing to press: its name is in the page (`aria-label`), never
 * only in a hover.
 */
function ReactionPicture(props: {
  readonly emoji: CourierReactionEmoji;
  readonly label: string;
  readonly className: string;
  readonly testId: string;
}): ReactNode {
  return (
    <span
      role="img"
      aria-label={props.label}
      data-testid={props.testId}
      className={props.className}
    >
      <span aria-hidden>{props.emoji}</span>
    </span>
  );
}

/**
 * The bot's reaction under the person's bubble, on the bubble's side: emoji
 * only, named for a screen reader. Draws nothing, and takes no room, without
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
      className="mt-1 flex max-w-[86%] min-w-0 self-end"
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
 * first, filled, and a button that takes it back where they may write
 * (`onRemove`), then each other person's as a picture. Draws nothing, and
 * takes no room, without one.
 */
export function CourierPersonReactionMarks(props: {
  readonly own: CourierReactionEmoji | null;
  readonly others: ReadonlyArray<CourierReactionEmoji>;
  readonly onRemove: (() => void) | null;
}): ReactNode {
  const { own, others, onRemove } = props;
  if (own === null && others.length === 0) return null;
  return (
    <div
      data-testid="courier-person-reactions"
      className="flex max-w-[86%] min-w-0 flex-wrap items-center gap-1 self-start"
    >
      {own === null ? null : <OwnReaction emoji={own} onRemove={onRemove} />}
      {others.map((emoji, index) => (
        <ReactionPicture
          key={`${emoji}:${String(index)}`}
          emoji={emoji}
          label={`Someone reacted with ${courierReactionName(emoji)}`}
          className={OTHERS_PILL}
          testId="courier-other-reaction"
        />
      ))}
    </div>
  );
}

/** The viewer's own reaction: a button that takes it back, or a picture. */
function OwnReaction(props: {
  readonly emoji: CourierReactionEmoji;
  readonly onRemove: (() => void) | null;
}): ReactNode {
  const name = courierReactionName(props.emoji);
  if (props.onRemove === null) {
    return (
      <ReactionPicture
        emoji={props.emoji}
        label={`You reacted with ${name}`}
        className={OWN_PILL}
        testId="courier-person-reaction"
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={`You reacted with ${name}. Remove`}
      aria-pressed
      data-testid="courier-person-reaction"
      onClick={props.onRemove}
      className={cn(
        OWN_PILL,
        "cursor-pointer transition-colors hover:bg-primary/25 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11 pointer-coarse:min-w-11",
      )}
    >
      <span aria-hidden>{props.emoji}</span>
    </button>
  );
}

/**
 * React, in the line under a bot's bubble: the set as a menu, one named row
 * each, the reaction already left marked as the current choice. Picking
 * another replaces it; Remove reaction takes it back.
 */
export function CourierReactionPicker(props: {
  readonly current: CourierReactionEmoji | null;
  readonly onPick: (emoji: CourierReactionEmoji | null) => void;
}): ReactNode {
  const size = useIsMobileViewport() ? "icon" : "icon-xs";
  const { current, onPick } = props;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label="React"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size={size} aria-label="React">
            <SmilePlus className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent align="start" aria-label="Reactions">
        <DropdownMenuRadioGroup
          value={current ?? ""}
          onValueChange={(next) => {
            const emoji = COURIER_REACTION_EMOJI.find((each) => each === next);
            if (emoji === undefined || emoji === current) return;
            onPick(emoji);
          }}
        >
          {COURIER_REACTION_EMOJI.map((emoji) => (
            <DropdownMenuRadioItem
              key={emoji}
              value={emoji}
              data-testid="courier-reaction-choice"
            >
              <span aria-hidden>{emoji}</span>
              <span>{capitalized(courierReactionName(emoji))}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {current === null ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="courier-reaction-remove"
              onSelect={() => {
                onPick(null);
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
 * The bot's `traycer_react` call in the Detailed view, in place of its card.
 * A reaction with an emoji outside the six this app draws (a newer client's,
 * or a malformed one) draws nothing at all.
 */
export function CourierBotReactionCallLine(props: {
  readonly emoji: string | null;
}): ReactNode {
  const { emoji } = props;
  if (emoji !== null && !isPersonReactionEmoji(emoji)) return null;
  return (
    <CourierReactionLine
      lead="Reacted to your message with"
      cleared="Took back its reaction to your message"
      emoji={emoji}
    />
  );
}

/**
 * The people's reactions to one of the bot's messages in the Detailed view,
 * under the message: the viewer's own, then each other person's.
 */
export function CourierPersonReactionLines(props: {
  readonly own: CourierReactionEmoji | null;
  readonly others: ReadonlyArray<CourierReactionEmoji>;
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
      {props.others.map((emoji, index) => (
        <CourierReactionLine
          key={`${emoji}:${String(index)}`}
          lead="Someone reacted with"
          cleared=""
          emoji={emoji}
        />
      ))}
    </>
  );
}

/**
 * The people's reactions under the bot's send `blockId` in the row being
 * drawn, from the chat's reactions: what a bot's bubble draws under itself,
 * whole, so the bubble holds only this.
 */
export function CourierSendReactions(props: {
  readonly blockId: string;
}): ReactNode {
  const { own, others, pick } = useCourierSendReactions(props.blockId);
  return (
    <CourierPersonReactionMarks
      own={own}
      others={others}
      onRemove={
        pick === null || own === null
          ? null
          : () => {
              pick(null);
            }
      }
    />
  );
}

/**
 * React, for the bot's send `blockId`, beside the bubble's other actions; or
 * nothing where the person may not react to it.
 */
export function CourierSendReactPicker(props: {
  readonly blockId: string;
}): ReactNode {
  const { own, pick } = useCourierSendReactions(props.blockId);
  if (pick === null) return null;
  return <CourierReactionPicker current={own} onPick={pick} />;
}

/**
 * The bot's reaction under the person's message `messageId`, on the bubble's
 * side, in a bot's conversation: what the person's bubble draws under itself,
 * whole. Nothing, and no room, without one.
 */
export function CourierPersonMessageReaction(props: {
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
}
