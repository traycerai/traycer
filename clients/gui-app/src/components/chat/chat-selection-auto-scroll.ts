import type { ChatTimelineReaderGestureIntent } from "./chat-timeline-follow-latch";

const EDGE_SIZE = 32;
const MAX_STEP = 12;

/** Keep a mouse selection moving when Chromium stops scrolling at a panel edge. */
export function watchChatSelectionAutoScroll(
  node: HTMLElement,
  onReaderGesture: (intent: ChatTimelineReaderGestureIntent) => void,
): () => void {
  let pointer: PointerEvent | null = null;
  let frame: number | null = null;
  let lastScrollTop = node.scrollTop;

  const cancelFrame = (): void => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  const stop = (): void => {
    pointer = null;
    cancelFrame();
  };
  const tick = (): void => {
    frame = null;
    const selection = window.getSelection();
    if (
      pointer === null ||
      !node.isConnected ||
      node.clientHeight === 0 ||
      selection === null ||
      selection.isCollapsed ||
      !node.contains(selection.anchorNode) ||
      !node.contains(selection.focusNode)
    )
      return;

    const box = node.getBoundingClientRect();
    // The composer overlays the list; its reserved scroll padding is not text.
    const inset = parseFloat(getComputedStyle(node).scrollPaddingBottom) || 0;
    const top = Math.max(0, box.top + node.clientTop);
    const bottom = Math.min(window.innerHeight, box.bottom - inset);
    const edge = Math.min(EDGE_SIZE, (bottom - top) / 2);
    if (edge <= 0) return;
    const distance =
      pointer.clientY < top + edge
        ? pointer.clientY - top - edge
        : Math.max(0, pointer.clientY - bottom + edge);
    if (distance === 0) return;

    onReaderGesture({
      direction: distance < 0 ? "away-from-end" : "toward-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // Leave native selection scrolling alone on frames where it already moved.
    const previous = node.scrollTop;
    const nativeMoved = previous !== lastScrollTop;
    if (!nativeMoved) {
      node.scrollTop = Math.max(
        0,
        Math.min(
          node.scrollHeight - node.clientHeight,
          previous + Math.max(-MAX_STEP, Math.min(MAX_STEP, distance)),
        ),
      );
    }
    lastScrollTop = node.scrollTop;

    // A stationary pointer produces no new native selection endpoint after a
    // scripted scroll. Hit-test inside the viewport, preserving the anchor and
    // direction, and never extend into the composer or a neighbouring pane.
    if (
      !nativeMoved &&
      node.scrollTop !== previous &&
      typeof document.caretPositionFromPoint === "function"
    ) {
      const caret = document.caretPositionFromPoint(
        Math.max(box.left + 1, Math.min(box.right - 1, pointer.clientX)),
        Math.max(top + 1, Math.min(bottom - 1, pointer.clientY)),
      );
      if (caret !== null && node.contains(caret.offsetNode)) {
        selection.extend(caret.offsetNode, caret.offset);
      }
    }
    if (nativeMoved || node.scrollTop !== previous) {
      frame = requestAnimationFrame(tick);
    }
  };
  const start = (event: PointerEvent): void => {
    stop();
    const target = event.target;
    if (
      event.pointerType !== "mouse" ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.defaultPrevented ||
      !(target instanceof Element) ||
      target === node ||
      target.closest(
        "input, textarea, button, [contenteditable]:not([contenteditable='false']), [draggable='true']",
      )
    )
      return;
    // Native bubbling reaches us before a nested scroller's React handler.
    for (
      let element: Element | null = target;
      element !== null && element !== node;
      element = element.parentElement
    ) {
      const { overflowY } = getComputedStyle(element);
      if (
        (overflowY === "auto" || overflowY === "scroll") &&
        element.scrollHeight > element.clientHeight
      )
        return;
    }
    pointer = event;
    lastScrollTop = node.scrollTop;
  };
  const move = (event: PointerEvent): void => {
    if (pointer === null || event.pointerId !== pointer.pointerId) return;
    if ((event.buttons & 1) === 0) {
      stop();
      return;
    }
    pointer = event;
    if (frame === null) frame = requestAnimationFrame(tick);
  };

  node.addEventListener("pointerdown", start);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
  window.addEventListener("blur", stop);
  node.addEventListener("dragstart", stop);
  return () => {
    stop();
    node.removeEventListener("pointerdown", start);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
    window.removeEventListener("blur", stop);
    node.removeEventListener("dragstart", stop);
  };
}
