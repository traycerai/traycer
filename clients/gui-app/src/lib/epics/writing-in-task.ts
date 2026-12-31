import { useEffect, useSyncExternalStore } from "react";

/**
 * Whether somebody is writing in the task in front, for a window that must not
 * open over them: the focus is in a text field they have typed, pasted or
 * dictated in since the task came in front, or a dictation runs for a box of
 * the task, wherever the focus is. A press that leaves the field counts until
 * its click is done. Focus alone says nothing: the message box takes it by
 * itself when a task opens.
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

const PRESS_ENDS = ["pointerup", "mouseup", "pointercancel"] as const;

let writtenIn = new WeakSet<Element>();
/**
 * A press that began while somebody was writing. It takes the focus from their
 * field before its click arrives, and that click may be the one on Send.
 */
let pressWhileWriting = false;
let pressEnd: number | undefined;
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

/** What was written in `field` was sent or replaced. */
export function noteWritingGone(field: Element): void {
  writtenIn.delete(field);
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

function onPointerDown(): void {
  window.clearTimeout(pressEnd);
  pressWhileWriting = isFocusWrittenIn();
}

/** A finger moves the focus here, after its `pointerup`. */
function onMouseDown(): void {
  window.clearTimeout(pressEnd);
  pressWhileWriting ||= isFocusWrittenIn();
}

/** The click follows within the same task. */
function onPressEnd(): void {
  window.clearTimeout(pressEnd);
  pressEnd = window.setTimeout(() => {
    pressWhileWriting = false;
    notify();
  }, 0);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    writtenIn = new WeakSet();
    pressWhileWriting = false;
    for (const name of WRITING_EVENTS) {
      document.addEventListener(name, onWritingEvent, true);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("mousedown", onMouseDown, true);
    for (const name of PRESS_ENDS) {
      document.addEventListener(name, onPressEnd, true);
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
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("mousedown", onMouseDown, true);
    for (const name of PRESS_ENDS) {
      document.removeEventListener(name, onPressEnd, true);
    }
    document.removeEventListener("focusin", notify);
    document.removeEventListener("focusout", notify);
  };
}

function isFocusWrittenIn(): boolean {
  const focused = document.activeElement;
  return focused !== null && writtenIn.has(focused);
}

function isWriting(epicId: string): boolean {
  return dictations.has(epicId) || pressWhileWriting || isFocusWrittenIn();
}

/** Listens while mounted: mount it with the task that is in front. */
export function useIsWritingInTask(epicId: string): boolean {
  return useSyncExternalStore(subscribe, () => isWriting(epicId));
}
