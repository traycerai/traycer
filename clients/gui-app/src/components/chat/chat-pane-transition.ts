/**
 * A pick here is already keyed (and animated) by the tile. For other changes
 * of the list actually on screen, start a new list only for work that belongs
 * to the destination view. A pending request needs its containers opened
 * again, or cancellation if it was a quote. A gesture outranks a saved place.
 * Learning history or kind alone leaves the live reader and end latch alone.
 */
export function needsFreshChatList(input: {
  preferenceChanged: boolean;
  jumpPending: boolean;
  readerMoved: boolean;
  destinationHasPosition: boolean;
}): boolean {
  return (
    input.preferenceChanged ||
    input.jumpPending ||
    (!input.readerMoved && input.destinationHasPosition)
  );
}
