import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { taskReservationsSnapshot } from "./pending-task";

/** Where a message box was, and its page's surface, as its Send was pressed. */
export interface SentBox {
  readonly box: DOMRect;
  readonly surface: DOMRect;
}

/** A task this window's Send has just opened, until its entrance is over. */
export interface TaskEntrance {
  readonly tabId: string;
  /** `null` when the box was not wholly on screen in its compact size. */
  readonly sentBox: SentBox | null;
}

/**
 * In this window's memory only, so a task opened, synced or reloaded has none.
 */
const taskEntrance = createStore<TaskEntrance | null>(() => null);

/** The draft's message box, read before its Send swaps the page. */
export function measureSentBox(draftId: string): SentBox | null {
  const surface = document.querySelector<HTMLElement>(
    `[data-surface-ref="${CSS.escape(`draft:${draftId}`)}"]`,
  );
  const shell = surface?.querySelector<HTMLElement>("[data-composer-shell]");
  if (surface === null || !shell || "composerExpanded" in shell.dataset)
    return null;
  const box = shell.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return null;
  for (
    let clip = shell.parentElement;
    clip !== null && surface.contains(clip);
    clip = clip.parentElement
  ) {
    if (getComputedStyle(clip).overflowY === "visible") continue;
    const seen = clip.getBoundingClientRect();
    if (
      box.top < seen.top ||
      box.bottom > seen.bottom ||
      box.left < seen.left ||
      box.right > seen.right
    )
      return null;
  }
  return { box, surface: surface.getBoundingClientRect() };
}

/** The Send of `draftId` has opened its task: the task may play its entrance. */
export function startTaskEntrance(
  draftId: string,
  sentBox: SentBox | null,
): void {
  const reservation = taskReservationsSnapshot().get(draftId);
  if (reservation === undefined) return;
  taskEntrance.setState({ tabId: reservation.tabId, sentBox }, true);
}

export function endTaskEntrance(entrance: TaskEntrance): void {
  if (taskEntrance.getState() === entrance) taskEntrance.setState(null, true);
}

export function useTaskEntrance(): TaskEntrance | null {
  return useStore(taskEntrance);
}
