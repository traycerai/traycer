import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";

const sent = new Map<string, string>();

/**
 * This window's canvas comments on their way with a message: the message's id,
 * by comment id. Kept in memory alone: the saved record holds these comments
 * as it holds those in the boxes, so a window that ends before the answer
 * shows them again instead of losing them.
 */
export const sentCanvas: ReadonlyMap<string, string> = sent;

type SentCanvasEnd = (
  annotationIds: ReadonlySet<string>,
  arrived: boolean,
) => void;

let listener: SentCanvasEnd | null = null;

/** What the boxes do once comments are no longer on their way. */
export function onSentCanvasEnd(end: SentCanvasEnd): void {
  listener = end;
}

export function noteSentCanvas(
  messageId: string,
  records: readonly BrowserAnnotationRecord[],
): void {
  for (const { annotationId, source } of records)
    if (source.kind === "canvas") sent.set(annotationId, messageId);
}

/** A comment the person takes off a box stays off, whatever its message does. */
export function forgetSentCanvas(annotationId: string): void {
  sent.delete(annotationId);
}

export function endSentCanvas(
  messageIds: readonly string[],
  arrived: boolean,
): void {
  const ended = new Set<string>();
  for (const [annotationId, messageId] of sent)
    if (messageIds.includes(messageId)) ended.add(annotationId);
  if (ended.size === 0) return;
  for (const annotationId of ended) sent.delete(annotationId);
  listener?.(ended, arrived);
}
