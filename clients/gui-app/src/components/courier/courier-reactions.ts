import {
  PERSON_REACTION_EMOJI,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";

/** The one set a reaction is picked from, in the picker's order. */
export const COURIER_REACTION_EMOJI = PERSON_REACTION_EMOJI;

export type CourierReactionEmoji = PersonReactionEmoji;

/** What a screen reader says for each, as the picker and the marks name it. */
const REACTION_NAMES: Readonly<Record<CourierReactionEmoji, string>> = {
  "👍": "thumbs up",
  "👀": "eyes",
  "✅": "check mark",
  "🎉": "party popper",
  "❤️": "heart",
  "😄": "smile",
};

export function courierReactionName(emoji: CourierReactionEmoji): string {
  return REACTION_NAMES[emoji];
}

/**
 * The reaction left once `emoji` is picked while `current` is the person's:
 * that one, or none when it is the one they already gave (a second pick takes
 * it back).
 */
export function courierReactionAfterPick(
  emoji: CourierReactionEmoji,
  current: CourierReactionEmoji | null,
): CourierReactionEmoji | null {
  return emoji === current ? null : emoji;
}
