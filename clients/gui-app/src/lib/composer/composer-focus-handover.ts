/**
 * The chat whose message box was replaced while the person was typing in it.
 * The box that takes over focuses itself as they left it, on a phone too,
 * where a box that only appeared must not raise the keyboard.
 */
let handedOverChatId: string | null = null;

/** Called before the old box goes; nothing when focus is elsewhere. */
export function handOverComposerFocus(chatId: string): void {
  const box = document.activeElement?.closest("[data-restored-chat-composer]");
  if (box?.getAttribute("data-restored-chat-composer") === chatId)
    handedOverChatId = chatId;
}

/** Whether the chat's new box is to take focus. True once per hand-over. */
export function takeComposerFocusHandover(chatId: string): boolean {
  if (handedOverChatId !== chatId) return false;
  handedOverChatId = null;
  return true;
}
