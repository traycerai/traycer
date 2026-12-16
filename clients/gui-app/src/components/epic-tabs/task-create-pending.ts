import { useMemo, type FocusEvent } from "react";
import { HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { useTaskReservationForTab } from "@/stores/home/pending-task";

/**
 * Pointer input passes through everything but the chat's message box, found
 * by `[data-chat-composer]` in the task's sheet or in its chat's hosted
 * record, wherever it is drawn.
 */
const MESSAGE_BOX_ONLY_POINTER_CLASS =
  "[&_*]:pointer-events-none [&_[data-chat-composer]]:pointer-events-auto [&_[data-chat-composer]_*]:pointer-events-auto";

/** Focus that lands outside the message box of view tab `tabId` goes back into it. */
function keepFocusInMessageBox(
  tabId: string,
): (event: FocusEvent<HTMLElement>) => void {
  return (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest("[data-chat-composer]") !== null) return;
    const editable = '[data-chat-composer] [contenteditable="true"]';
    const box = document.querySelector<HTMLElement>(
      `[data-epic-surface="${CSS.escape(tabId)}"] ${editable}, [${HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE}="${CSS.escape(tabId)}"] ${editable}`,
    );
    if (box === null) target.blur();
    else box.focus({ preventScroll: true });
  };
}

/** What an element of view tab `tabId`'s task spreads to take only message-box input. */
export interface MessageBoxOnlyGuard {
  readonly className: string | null;
  readonly onFocusCapture:
    | ((event: FocusEvent<HTMLElement>) => void)
    | undefined;
}

const NO_GUARD: MessageBoxOnlyGuard = {
  className: null,
  onFocusCapture: undefined,
};

/**
 * Until the task's create is answered, the chat's message box is the one part
 * of its surface that takes input.
 */
export function useMessageBoxOnlyGuard(
  tabId: string | null,
): MessageBoxOnlyGuard {
  const pending = useTaskReservationForTab(tabId)?.state === "reserved";
  return useMemo(
    () =>
      pending && tabId !== null
        ? {
            className: MESSAGE_BOX_ONLY_POINTER_CLASS,
            onFocusCapture: keepFocusInMessageBox(tabId),
          }
        : NO_GUARD,
    [pending, tabId],
  );
}
