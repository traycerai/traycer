import { CHAT_SUBSCRIBE_PERSON_REACTION_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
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
 * Whether a chat's stream speaks reactions: `chat.subscribe` 1.53 or newer
 * (`CHAT_SUBSCRIBE_PERSON_REACTION_MINOR`). Below it a host would take the
 * person's reaction for a typed message and run it, so no bubble offers one.
 * `null`, a line not negotiated yet, is no.
 */
export function chatLineServesReactions(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_PERSON_REACTION_MINOR
  );
}
