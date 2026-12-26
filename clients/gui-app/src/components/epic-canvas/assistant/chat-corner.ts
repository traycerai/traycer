import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TILE_MODAL_SELECTOR } from "@/lib/canvas/tile-modal-dom";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * Marks the assistant's menu, which stands over the top right corner of its
 * chat. The chat may paint in the hosted plane, outside the element that holds
 * the menu, so what it draws in that corner finds the menu on the page.
 */
export const CHAT_CORNER_PROPS = { "data-chat-corner": "" } as const;

/** The menu over the corner of `pane`, or `null` where none stands. */
export function chatCornerOver(pane: HTMLElement): Element | null {
  if (pane.closest(TILE_MODAL_SELECTOR) !== null) return null;
  const paneBox = pane.getBoundingClientRect();
  return (
    [...document.querySelectorAll("[data-chat-corner]")].find((corner) => {
      const box = corner.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.left > paneBox.left &&
        box.left < paneBox.right &&
        box.top >= paneBox.top &&
        box.top < paneBox.bottom
      );
    }) ?? null
  );
}

/**
 * Whether a row at the top of the chat around this place runs under the
 * assistant's menu, and has to leave it room. On a phone the menu is in the
 * app's header.
 */
export function useUnderChatCorner(): boolean {
  const epicId = useMaybeOpenEpicHandle()?.epicId ?? null;
  const assistantTask = useIsAssistantTask(epicId);
  return !useIsMobileViewport() && assistantTask;
}
