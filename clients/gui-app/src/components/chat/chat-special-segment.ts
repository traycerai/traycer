import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
} from "@/stores/composer/chat-store";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";

// A synthesized row whose single segment is a setup-card / forked-chat-link /
// imported-chat-marker / auto-judge-unattended-denial / auto-judge-notice /
// bot-exchanges renders that segment
// directly - its own card and its own find anchor -
// instead of a normal message body. Both the renderer
// (renderSpecialSegment in chat-message.tsx) and the find projection
// (chatFindUnitsForMessage in chat-find-projection.ts) key off this shape, so it
// lives in one place to keep them from drifting.
export function singleSpecialSegment(
  segments: ReadonlyArray<MessageSegment>,
): MessageSegment | null {
  if (segments.length !== 1) return null;
  const segment = segments[0];
  if (
    segment.kind === "setup-card" ||
    segment.kind === "forked-chat-link" ||
    segment.kind === "imported-chat-marker" ||
    segment.kind === "auto-judge-unattended-denial" ||
    segment.kind === "auto-judge-notice"
  ) {
    return segment;
  }
  return null;
}

/**
 * A row the transcript deliberately draws nothing for.
 *
 * A person's reaction: it is drawn as a mark under the bot's bubble it names
 * (`person-reaction-rows.ts`), never as a bubble of its own.
 *
 * PagerDuty's Allow note starts a bot turn. The trigger card already says
 * what is watched, and hosts can vary the instructions after the first sentence.
 *
 * The legacy auto-mode judge notice. Hosts no longer write it - the judge's reason rides
 * the approval card it escalated to, and a durable line that outlived its
 * condition read as a present fault long after the mode was switched - but
 * rows already on disk keep their ORDINAL, so the projection still produces
 * them and `useRenderedMessages` still enumerates them (the row-projection
 * equivalence suite holds it to the host's list, row for row).
 *
 * The one predicate both halves of "draw nothing" read:
 * {@link withholdUnpaintedRows}, which keeps the row out of the list, and
 * `ChatMessage`, which paints nothing for one that reaches it anyway.
 */
export function rowPaintsNothing(message: ChatMessageModel): boolean {
  const outside = message.externalMessage;
  return (
    singleSpecialSegment(message.segments)?.kind === "auto-judge-notice" ||
    (outside?.sender.provider === "pagerduty" &&
      outside.note?.kind === "told" &&
      message.content.startsWith(
        "A person allowed the trigger the bot asked for on PagerDuty.",
      )) ||
    personReactionOfRow(message) !== null
  );
}

/**
 * The rendered rows minus those that paint nothing, but a person's reaction,
 * which leaves later ({@link withholdPersonReactionRows}) - the renderer-policy
 * withholding `transcript-list-rows.ts` already honours for the pinned-todo
 * pass ("A hydrated row the renderer withheld is OMITTED, not placeholder'd").
 *
 * Withheld here rather than painted as an empty `ChatMessage`: the timeline
 * wraps every row it draws in its own padded frame, so a row that renders
 * `null` still leaves a blank band in the transcript. Omitting the model lets
 * the list suppress the ordinal instead, and the host's numbering of every
 * other row is untouched.
 *
 * Returns `messages` itself when nothing is withheld, so the memo chain it
 * feeds does not churn on every streamed token.
 */
export function withholdUnpaintedRows(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<ChatMessageModel> {
  const withheld = (message: ChatMessageModel): boolean =>
    rowPaintsNothing(message) && personReactionOfRow(message) === null;
  if (!messages.some(withheld)) return messages;
  return messages.filter((message) => !withheld(message));
}

/**
 * The rows a view draws minus every person's reaction. Applied after the bots
 * view's projection, not with {@link withholdUnpaintedRows}: a reaction paints
 * nothing, but it is still a person's row, so the projection reads it as the
 * end of the turn before it (a greeting's, for one) before it leaves. Returns
 * `messages` itself when it holds no reaction.
 */
export function withholdPersonReactionRows(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<ChatMessageModel> {
  const isReaction = (message: ChatMessageModel): boolean =>
    personReactionOfRow(message) !== null;
  if (!messages.some(isReaction)) return messages;
  return messages.filter((message) => !isReaction(message));
}
