import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierSkillChangeOf } from "@/components/courier/courier-skills";

/**
 * Whether a projected segment is one of the quiet centred lines the bot view
 * draws in place of what the bot did beside its messages: the chats it
 * messaged, the documents it changed, or a skill it changed. A line belongs
 * to no bubble: it has no time, face or actions of its own.
 */
export function isCourierLine(item: object): boolean {
  return (
    courierExchangeOf(item) !== null ||
    courierDocumentsOf(item) !== null ||
    courierSkillChangeOf(item) !== null
  );
}

/**
 * Whether every segment of `segments` is a line: a turn that tells the person
 * nothing.
 */
export function isLinesOnly(segments: ReadonlyArray<object>): boolean {
  return segments.length > 0 && segments.every(isCourierLine);
}

/** How many of `segments` are lines before the first that is not. */
export function leadingLineCount(segments: ReadonlyArray<object>): number {
  const first = segments.findIndex((segment) => !isCourierLine(segment));
  return first === -1 ? segments.length : first;
}
