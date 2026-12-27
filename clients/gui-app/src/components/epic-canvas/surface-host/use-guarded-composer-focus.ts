import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  openDialogSurfaces,
  subscribeDialogSurfaces,
} from "@/components/ui/dialog-surfaces";

function returnFocus(editor: HTMLElement, record: HTMLDivElement): void {
  const active = document.activeElement;
  if (
    active !== null &&
    active !== document.body &&
    active !== document.documentElement
  )
    return;
  if (
    !document.hasFocus() ||
    !record.contains(editor) ||
    !editor.isContentEditable ||
    editor.closest('[inert], [aria-hidden="true"]') !== null ||
    openDialogSurfaces().length > 0
  )
    return;

  // The same editor still owns its selection. The normal composer focus
  // request would also scroll to the caret, moving the reader's viewport.
  editor.focus({ preventScroll: true });
}

/**
 * Chromium moves focus out of an inert record after the commit, without
 * a blur. Remember only the editor that was focused in that commit, once
 * for the whole read-only interval even if the serving peer changes again.
 */
export function useGuardedComposerFocus(
  ref: RefObject<HTMLDivElement | null>,
  active: boolean,
  guarded: boolean,
): void {
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const restore = pending.current;
    pending.current = null;
    if (!active) return;
    if (!guarded) {
      restore?.();
      return;
    }

    const record = ref.current;
    const editor = document.activeElement;
    if (
      record === null ||
      !(editor instanceof HTMLElement) ||
      !record.contains(editor) ||
      !editor.matches("[data-chat-composer] [data-composer-editor]") ||
      !document.hasFocus() ||
      openDialogSurfaces().length > 0
    )
      return;

    pending.current = () => returnFocus(editor, record);
    // An intervening choice still counts if focus later falls back to body.
    const cancel = () => {
      pending.current = null;
    };
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener("blur", cancel, { signal });
    for (const type of [
      "pointerdown",
      "keydown",
      "focusin",
      "visibilitychange",
    ]) {
      document.addEventListener(type, cancel, { capture: true, signal });
    }
    const unsubscribe = subscribeDialogSurfaces(() => {
      if (openDialogSurfaces().length > 0) cancel();
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [active, guarded, ref]);
}
