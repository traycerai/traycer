/**
 * The chat whose message box was replaced while the person was typing in it.
 * The box that takes over focuses itself as they left it, on a phone too,
 * where a box that only appeared must not raise the keyboard.
 */
let handedOverChatId: string | null = null;

/**
 * Called before the old box, drawn under the id `boxId`, goes; nothing when
 * focus is elsewhere, on one of the box's buttons too.
 */
export function handOverComposerFocus(boxId: string, chatId: string): void {
  const box = document.activeElement
    ?.closest("[data-composer-editor]")
    ?.closest("[data-opening-chat-composer]");
  if (box?.getAttribute("data-opening-chat-composer") === boxId)
    handedOverChatId = chatId;
}

/** For a box that comes in place of something else that held the focus. */
export function handComposerFocusTo(chatId: string): void {
  handedOverChatId = chatId;
}

/**
 * Whether focus was handed to the chat's new box, which asks once it can take
 * it. True once per hand-over.
 */
export function takeComposerFocusHandover(chatId: string): boolean {
  if (handedOverChatId !== chatId) return false;
  handedOverChatId = null;
  return true;
}

/** Forgets the outgoing account's hand-over. */
export function clearComposerFocusHandover(): void {
  handedOverChatId = null;
}
