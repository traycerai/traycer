import { useLayoutEffect, type RefObject } from "react";
import { CHAT_DOCK_PANEL_HEIGHT_PROPERTY } from "@/lib/chat/chat-dock-panel-height";

/**
 * The most a list opened from a chip on the dock's line may take: 40% of the
 * window, or half the chat pane (the nearest size container, `[data-chat-pane]`)
 * when that is less. The list scrolls inside it, so the chip above it and the
 * message box under it stay in view.
 */
export const CHAT_DOCK_LIST_MAX_HEIGHT_CLASS =
  "[--chat-dock-panel-height:min(40vh,50cqh)] max-h-(--chat-dock-panel-height)";

/** The same cap as a CSS value, for a list that also keeps to the room left. */
export const CHAT_DOCK_LIST_MAX_HEIGHT_CSS = "min(40vh, 50cqh)";

/** What a list leaves between the dock's line and the pane's top edge. */
const LIST_LINE_MARGIN_PX = 8;

/**
 * Fits a list opened from a chip on the dock's line to the room the pane has
 * left, so the line (and the chip that opened the list) stays inside the pane:
 * everything under the line (a question card, the message box) takes the
 * height it takes, and the list gets what is left above it, never more than
 * `cap` (a CSS length, normally `CHAT_DOCK_LIST_MAX_HEIGHT_CSS`).
 *
 * `listRef` is the list's own scrolling box (it should scroll on its own:
 * `overflow-y-auto`), rendered inside the dock (`[data-testid="chat-lower-dock"]`,
 * whose line is `[data-testid="chat-dock-chip-row"]`), inside the chat's lower
 * stack (`[data-chat-lower-surfaces-overlay]`) in the chat pane
 * (`[data-chat-pane]`). The list's max-height and the worker bands
 * read the same fitted height. The class supplies the cap before the first fit.
 *
 * Measured once when the box mounts, then whenever the lower stack as a whole
 * or the pane changes height (a card arriving, a card opening inside the list,
 * the box growing). Shrinking the list moves the line down by the same amount,
 * so one measure settles it. The stack is a bottom-anchored block whose
 * children reach it through `display: contents` wrappers, and its height is
 * what the transcript insets itself by, so a list cannot simply be its one
 * flex child that shrinks. Written to the box's style rather than held in
 * state: it is the box's own geometry, and nothing reads it back.
 */
export function useChatDockListFit(
  listRef: RefObject<HTMLElement | null>,
  cap: string,
): void {
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return undefined;
    const pane = list.closest<HTMLElement>("[data-chat-pane]");
    const slot = list.closest('[data-testid="chat-dock-attached-panel-slot"]');
    const fit = (): void => {
      const dock = list.closest('[data-testid="chat-lower-dock"]');
      if (dock === null) return;
      const line = dock.querySelector<HTMLElement>(
        '[data-testid="chat-dock-chip-row"]',
      );
      if (line === null) return;
      const paneTop = pane === null ? 0 : pane.getBoundingClientRect().top;
      const spare =
        line.getBoundingClientRect().top - paneTop - LIST_LINE_MARGIN_PX;
      // An attached panel moves the line by its animated slot height.
      // Its child already has the next height. Account for that difference
      // so a resize never feeds the next frame's size back into this one.
      const content = slot?.firstElementChild;
      const adjustment =
        slot && content
          ? slot.getBoundingClientRect().height -
            content.getBoundingClientRect().height
          : 0;
      const room = Math.max(
        0,
        list.getBoundingClientRect().height + adjustment + spare,
      );
      list.style.setProperty(
        CHAT_DOCK_PANEL_HEIGHT_PROPERTY,
        `min(${cap}, ${room}px)`,
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    const stack = list.closest("[data-chat-lower-surfaces-overlay]");
    if (stack !== null) observer.observe(stack);
    if (pane !== null) observer.observe(pane);
    return () => {
      observer.disconnect();
    };
  }, [listRef, cap]);
}
