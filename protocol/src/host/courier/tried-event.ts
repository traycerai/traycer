import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  triedEventSchema,
  type TriedEvent,
} from "@traycer/protocol/persistence/epic/outside-conversation";

/**
 * # A past event a person has their bot try
 *
 * The person presses "Try this" beside something that already happened in a
 * service, and the bot works on it as it would on a new one. The press travels
 * as an ordinary message of the person: its first paragraph names the event in
 * this attribute, and its text says the same in words, for the agent and for a
 * reader that does not know the attribute. An editor that loads the message
 * drops it.
 */
export const COURIER_TRIED_EVENT_ATTR = "triedEvent";

/** The event a message has the bot try, `null` for any other message. */
export function triedEventOf(content: JsonContent | null): TriedEvent | null {
  const first = content?.content?.at(0);
  if (first?.type !== "paragraph") return null;
  const stored = first.attrs?.[COURIER_TRIED_EVENT_ATTR];
  return stored === undefined
    ? null
    : (triedEventSchema.safeParse(stored).data ?? null);
}

/** The message that has the bot try `tried`, with `text` as its words. */
export function triedEventContent(
  tried: TriedEvent,
  text: string,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { [COURIER_TRIED_EVENT_ATTR]: tried },
        content: [{ type: "text", text }],
      },
    ],
  };
}
