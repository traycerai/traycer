import type { PersonReactionEmoji } from "@traycer/protocol/host/courier/person-reaction";

export type CourierReactionEmoji = PersonReactionEmoji;

/** What a screen reader says for each, as the marks name it. */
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
