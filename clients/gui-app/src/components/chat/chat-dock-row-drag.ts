import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";

/** Whether a row of the queue's list is being dragged to another place. */
let queuedRowInHand = false;

/** Marks a queued row as being dragged until the returned cleanup runs. */
export function holdQueuedRow(): () => void {
  queuedRowInHand = true;
  return () => {
    queuedRowInHand = false;
  };
}

/**
 * Whether Escape belongs to a drag: a canvas or rail drag, or a queued row's.
 * The dock's Escape handlers leave the key to it instead of closing a list.
 */
export function escapeCancelsDrag(): boolean {
  return queuedRowInHand || useEpicDndStore.getState().activeSource !== null;
}
