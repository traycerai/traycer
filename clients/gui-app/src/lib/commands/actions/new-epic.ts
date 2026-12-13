/**
 * Docs: see ./README.md
 *
 * A new task opens as the task list's New task opens it, with its bot's
 * greeting (`openNewEpic`). `openNewEpicIntent` is the plain new draft, for a
 * control that stages something on the draft before it opens (a sandbox, a
 * terminal) or opens it in a tab group; it is drawn with the same greeting.
 *
 * The controller creates the draft only after it captures the current selection,
 * keeping navigation cancellation able to restore the tab the user started on.
 */
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { newDraftTabIntent } from "@/lib/tab-navigation/intents";

export function openNewEpicIntent() {
  // Resolve default settings together with the workspace when the draft is
  // created, so both use the composer's current placement host.
  return newDraftTabIntent(null);
}

/** A new task, opened as the task list's New task opens it: with its bot's greeting. */
export function openNewEpic(): void {
  startNewTask({ replace: false, environmentId: null });
}
