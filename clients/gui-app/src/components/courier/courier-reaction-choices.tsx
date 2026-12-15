import type { ReactNode } from "react";
import {
  COURIER_REACTION_EMOJI,
  courierReactionAfterPick,
  courierReactionName,
  type CourierReactionEmoji,
} from "@/components/courier/courier-reactions";
import { cn } from "@/lib/utils";

/**
 * The six reactions' keys at each size: a row of 32px keys with an 18px emoji
 * off a touch screen, which share the row evenly where it is narrower than
 * six of them (a narrow pane at a large text size); 44px round targets on
 * one. The person's own is pressed, in the fill their reaction under the
 * message has.
 */
const CHOICE = {
  row: cn(
    "grid h-8 w-8 min-w-0 shrink place-items-center rounded-lg text-[1.125rem] leading-none outline-none select-none transition-colors duration-90 ease-out",
    "hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-primary/15 aria-pressed:ring-1 aria-pressed:ring-primary/40 aria-pressed:ring-inset",
  ),
  touch:
    "grid size-11 shrink-0 place-items-center rounded-full text-2xl leading-none outline-none select-none aria-pressed:bg-foreground/8 active:bg-foreground/12 focus-visible:bg-foreground/12",
} as const;

/**
 * What a key says: the reaction's name, and for the person's own that it is
 * theirs and that pressing it takes it back.
 */
function choiceLabel(emoji: CourierReactionEmoji, pressed: boolean): string {
  const name = courierReactionName(emoji);
  return pressed
    ? `You reacted with ${name}. Remove`
    : name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The six reactions a person picks from, in the one set's order: one key
 * each, named, the person's own pressed. A key hands `onPicked` the reaction
 * left once it is pressed (`courierReactionAfterPick`): its own, or none on
 * the pressed one, which takes it back.
 */
export function CourierReactionChoices(props: {
  readonly size: keyof typeof CHOICE;
  readonly current: CourierReactionEmoji | null;
  /** -1 where the keys are reached by arrows from a container instead. */
  readonly tabIndex: 0 | -1;
  readonly onPicked: (emoji: CourierReactionEmoji | null) => void;
}): ReactNode {
  const { size, current, tabIndex, onPicked } = props;
  return COURIER_REACTION_EMOJI.map((emoji) => {
    const pressed = emoji === current;
    return (
      <button
        key={emoji}
        type="button"
        tabIndex={tabIndex}
        aria-label={choiceLabel(emoji, pressed)}
        aria-pressed={pressed}
        data-testid="courier-reaction-choice"
        data-courier-reaction-choice={emoji}
        onClick={() => {
          onPicked(courierReactionAfterPick(emoji, current));
        }}
        className={CHOICE[size]}
      >
        <span aria-hidden>{emoji}</span>
      </button>
    );
  });
}
