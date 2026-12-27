import { useEffect, useSyncExternalStore } from "react";

/**
 * Whether somebody is writing in the task in front, for a window that must not
 * open over them: the focus is in a text field they have typed, pasted or
 * dictated in since the task came in front, or a dictation runs for a box of
 * the task, wherever the focus is. Focus alone says nothing: the message box
 * takes it by itself when a task opens.
 */

const TEXT_FIELD =
  'textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="button"], [type="submit"], [type="reset"]), [contenteditable]:not([contenteditable="false"])';

/** `keydown` for the letters an editor puts in by itself, without `input`. */
const WRITING_EVENTS = [
  "input",
  "paste",
  "compositionstart",
  "keydown",
] as const;

let writtenIn = new WeakSet<Element>();
/** How many dictations run, by task. */
const dictations = new Map<string, number>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** Somebody's words went into `field`. */
export function noteWritten(field: Element): void {
  writtenIn.add(field);
  notify();
}

/** The message was sent: nothing is being written any more. */
export function noteMessageSent(): void {
  writtenIn = new WeakSet();
  notify();
}

/** Counts a dictation for a box of the task until the returned call. */
function noteDictation(epicId: string): () => void {
  dictations.set(epicId, (dictations.get(epicId) ?? 0) + 1);
  notify();
  return () => {
    const left = (dictations.get(epicId) ?? 0) - 1;
    if (left > 0) dictations.set(epicId, left);
    else dictations.delete(epicId);
    notify();
  };
}

/** Says that a dictation for a box of the task runs, while `pending`. */
export function useDictationInTask(
  epicId: string | null,
  pending: boolean,
): void {
  useEffect(() => {
    if (epicId === null || !pending) return undefined;
    return noteDictation(epicId);
  }, [epicId, pending]);
}

function onWritingEvent(event: Event): void {
  if (
    event instanceof KeyboardEvent &&
    (event.key.length !== 1 || event.ctrlKey || event.metaKey)
  ) {
    return;
  }
  // A field inside a shadow root is the focused element's own content.
  const [target] = event.composedPath();
  const focused = document.activeElement;
  if (focused === null || !(target instanceof Element)) return;
  if (target.closest(TEXT_FIELD) !== null) noteWritten(focused);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    writtenIn = new WeakSet();
    for (const name of WRITING_EVENTS) {
      document.addEventListener(name, onWritingEvent, true);
    }
    document.addEventListener("focusin", notify);
    document.addEventListener("focusout", notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    for (const name of WRITING_EVENTS) {
      document.removeEventListener(name, onWritingEvent, true);
    }
    document.removeEventListener("focusin", notify);
    document.removeEventListener("focusout", notify);
  };
}

function isWriting(epicId: string): boolean {
  const focused = document.activeElement;
  return dictations.has(epicId) || (focused !== null && writtenIn.has(focused));
}

/** Listens while mounted: mount it with the task that is in front. */
export function useIsWritingInTask(epicId: string): boolean {
  return useSyncExternalStore(subscribe, () => isWriting(epicId));
}
