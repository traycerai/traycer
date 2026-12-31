import { useMemo, useState } from "react";
import { shallow } from "zustand/shallow";
import { CHAT_MESSAGE_FIELD_UNCHANGED } from "@/components/chat/chat-stable-rows";
import { sameProjectedSegment } from "@/components/courier/courier-transcript-projection";
import type { ChatMessage } from "@/stores/composer/chat-store";

const TURN_CHECKS = Object.values({
  ...CHAT_MESSAGE_FIELD_UNCHANGED,
  // The preview of the whole turn, its hidden prose included. Nothing a bot
  // view draws reads it on a turn's row.
  content: () => true,
  segments: (a: ChatMessage, b: ChatMessage): boolean =>
    a.segments.length === b.segments.length &&
    a.segments.every((segment, index) =>
      sameProjectedSegment(segment, b.segments[index]),
    ),
  assistantMeta: (a: ChatMessage, b: ChatMessage): boolean =>
    shallow(a.assistantMeta, b.assistantMeta),
});

/**
 * `rows`, the projection of a bot's conversation, with each turn held as the
 * row drawn before while it draws the same: a turn's hidden work streams many
 * times a second, and each change projects its row again. Everything that reads
 * the rows after this, the list and its lookups alike, must read these.
 */
export function useHeldCourierRows(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  const [held, setHeld] = useState(rows);
  const next = useMemo(() => heldCourierRows(held, rows), [held, rows]);
  // During render, as `useStableValue` carries its value.
  if (next !== held) setHeld(next);
  return next;
}

function heldCourierRows(
  held: ReadonlyArray<ChatMessage>,
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  if (held === rows) return held;
  const heldById = new Map(held.map((row) => [row.id, row]));
  const next = rows.map((row) => {
    const prior = heldById.get(row.id);
    return prior !== undefined &&
      row.role === "assistant" &&
      TURN_CHECKS.every((unchanged) => unchanged(prior, row))
      ? prior
      : row;
  });
  return shallow(held, next) ? held : next;
}
