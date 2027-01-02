import { useRef, type KeyboardEvent, type MouseEvent } from "react";
import { CLICK_SLOP_PX } from "@/components/chat/use-click-not-drag";

interface Caret {
  readonly node: Node;
  readonly offset: number;
}

/**
 * The handlers of a button whose words are part of a message's text. They go on
 * a `role="button"` element: what stands in a `<button>` can't be selected, and
 * is copied as a button.
 *
 * A press takes no focus, so the person can type on, and a drag that starts on
 * the words selects from there. A double or triple click, Shift+click, a right
 * click and a drag of selected words are the browser's own. A press that moves
 * too far for a click never acts, wherever it began.
 */
export function useTextButton(act: () => void): {
  readonly onMouseDown: (event: MouseEvent<HTMLElement>) => void;
  readonly onClick: (event: MouseEvent<HTMLElement>) => void;
  readonly onAuxClick: (event: MouseEvent<HTMLElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
} {
  const selects = useRef(false);
  return {
    onMouseDown: (event) => {
      const { button, currentTarget, detail, nativeEvent, shiftKey } = event;
      selects.current = button === 0 && (detail > 1 || shiftKey);
      const isBrowsers =
        button === 2 ||
        (button === 0 && (selects.current || isSelected(nativeEvent)));
      if (isBrowsers) {
        // The browser selects only with the focus moved here.
        window.addEventListener(
          "mouseup",
          () => {
            if (document.activeElement === currentTarget)
              focusAround(currentTarget);
          },
          { once: true },
        );
      } else event.preventDefault();
      const selectsHere = button === 0 && !isBrowsers;
      const from = selectsHere
        ? pressedCaret(nativeEvent, currentTarget)
        : null;
      followDrag(nativeEvent, from, () => {
        selects.current = true;
        // An editor that keeps the focus takes the selection back.
        if (selectsHere) focusAround(currentTarget);
      });
    },
    onClick: (event) => {
      // A key's click has `detail` 0.
      if (event.detail > 0 && selects.current) return;
      act();
    },
    onAuxClick: (event) => {
      if (event.button === 1 && !selects.current) act();
    },
    onKeyDown: (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      // A held key is one press.
      if (!event.repeat) event.currentTarget.click();
    },
  };
}

/**
 * Calls `onDrag` once the press has moved too far for a click. With a place to
 * select `from`, it selects up to the pointer from then on, as the browser does
 * for a press it may handle.
 */
function followDrag(
  press: globalThis.MouseEvent,
  from: Caret | null,
  onDrag: () => void,
): void {
  const ends = new AbortController();
  let isDrag = false;
  const follow = (move: globalThis.MouseEvent): void => {
    if (move.buttons === 0) {
      ends.abort();
      return;
    }
    if (!isDrag) {
      if (
        Math.abs(move.clientX - press.clientX) <= CLICK_SLOP_PX &&
        Math.abs(move.clientY - press.clientY) <= CLICK_SLOP_PX
      ) {
        return;
      }
      isDrag = true;
      onDrag();
    }
    const to = caretAt(move);
    if (from === null || to === null) return;
    document
      .getSelection()
      ?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  };
  window.addEventListener("mousemove", follow, { signal: ends.signal });
  window.addEventListener("mouseup", () => ends.abort(), {
    signal: ends.signal,
  });
}

/** Puts the focus where a press on plain words does. */
function focusAround(button: HTMLElement): void {
  const around = button.parentElement?.closest<HTMLElement>("[tabindex]");
  if (around) around.focus({ preventScroll: true });
  else if (document.activeElement instanceof HTMLElement)
    document.activeElement.blur();
}

function isSelected(press: globalThis.MouseEvent): boolean {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed) return false;
  const caret = caretAt(press);
  return (
    caret !== null &&
    selection.getRangeAt(0).isPointInRange(caret.node, caret.offset)
  );
}

/** Where a selection from `press` starts, also on the edge around the words. */
function pressedCaret(
  press: globalThis.MouseEvent,
  button: HTMLElement,
): Caret | null {
  const words = button.firstElementChild;
  if (press.target !== button || words === null) return caretAt(press);
  const { left, right, top, bottom } = words.getBoundingClientRect();
  if (press.clientY < top) return caretFrom(left, top);
  if (press.clientY >= bottom) return caretFrom(right - 1, bottom - 1);
  return caretFrom(
    Math.min(Math.max(press.clientX, left), right - 1),
    press.clientY,
  );
}

/** The place in the text nearest to the pointer, also from outside the window. */
function caretAt(event: globalThis.MouseEvent): Caret | null {
  return caretFrom(
    Math.min(Math.max(event.clientX, 0), window.innerWidth - 1),
    Math.min(Math.max(event.clientY, 0), window.innerHeight - 1),
  );
}

function caretFrom(x: number, y: number): Caret | null {
  if (typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y);
    return position && { node: position.offsetNode, offset: position.offset };
  }
  // The use stays inside its `in` test: the platform-floor lint sees that guard.
  if ("caretRangeFromPoint" in document) {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari before 26.2 has only this spelling
    const range = document.caretRangeFromPoint(x, y);
    return range && { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}
