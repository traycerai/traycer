/**
 * A window that lands on a new draft from outside the app's own New task
 * controls (nothing restored, or the end of onboarding) reports it here, and
 * the new task opener (`new-conversation-actions`) marks it as a new task.
 *
 * A seam of its own so the tab navigation, which reports, does not import
 * the opener and everything the opener imports. A draft reported before the
 * opener listens waits here until it does.
 */
type NewDraftOpenedListener = (draftId: string) => void;

let listener: NewDraftOpenedListener | null = null;

const unheard: string[] = [];

/** Report that a window just opened onto new draft `draftId`. */
export function noteNewDraftOpened(draftId: string): void {
  if (listener === null) {
    unheard.push(draftId);
    return;
  }
  listener(draftId);
}

/** Hear every new draft reported, those reported before now first. */
export function onNewDraftOpened(next: NewDraftOpenedListener): () => void {
  listener = next;
  for (const draftId of unheard.splice(0)) next(draftId);
  return () => {
    if (listener === next) listener = null;
  };
}
