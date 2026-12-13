import { memo, type ComponentProps, type ReactNode } from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
 * first, filled (outlined and faded while it is on its way), then each other
 * person's as a picture named for who left it, in its label and in a hover. Draws nothing, and takes no room, without one.
 */
export function CourierPersonReactionMarks(props: {
  readonly own: CourierReactionEmoji | null;
  readonly ownPending: boolean;
  readonly others: ReadonlyArray<CourierOtherReaction>;
}): ReactNode {
  const { own, ownPending, others } = props;
  if (own === null && others.length === 0) return null;
  return (
    <div
      data-testid="courier-person-reactions"
      className="flex max-w-[86%] min-w-0 flex-wrap items-center gap-1 self-start"
    >
      {own === null ? null : <OwnReaction emoji={own} pending={ownPending} />}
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
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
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

/** The viewer's own reaction: a picture, faded while it is on its way. */
function OwnReaction(props: {
  readonly emoji: CourierReactionEmoji;
  readonly pending: boolean;
}): ReactNode {
  const { emoji, pending } = props;
  return (
    <ReactionPicture
      emoji={emoji}
      label={`You reacted with ${courierReactionName(emoji)}${pending ? ", sending" : ""}`}
      className={pending ? OWN_PENDING_PILL : OWN_PILL}
      testId="courier-person-reaction"
    />
  );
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
  const { own, ownPending, others } = useCourierSendReactions(blockId);
  return (
    <CourierPersonReactionMarks
      own={own}
      ownPending={ownPending}
      others={others}
    />
  );
});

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
