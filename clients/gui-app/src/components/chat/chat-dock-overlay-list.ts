/**
 * The most a list opened from a chip on the dock's line may take: 40% of the
 * window, or half the chat pane (the nearest size container, `[data-chat-pane]`)
 * when that is less. The list scrolls inside it, so the chip above it and the
 * message box under it stay in view.
 */
export const CHAT_DOCK_LIST_MAX_HEIGHT_CLASS = "max-h-[min(40vh,50cqh)]";

/** The same cap as a CSS value, for a list that also keeps to the room left. */
export const CHAT_DOCK_LIST_MAX_HEIGHT_CSS = "min(40vh, 50cqh)";
