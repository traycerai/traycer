/**
 * The focus requests an "Open in Traycer" link made in this window, by the
 * press each came from. A person pressed that link outside the app, so a chat
 * the task's lists do not hold is told to them; any other request waits for
 * its record without a word.
 */
interface ChatLinkRequest {
  readonly epicId: string;
  readonly chatId: string;
  readonly focusedAt: number | undefined;
}

const untold = new Set<string>();

function requestKey(request: ChatLinkRequest): string {
  return `${request.epicId}|${request.chatId}|${request.focusedAt ?? ""}`;
}

export function markChatLinkRequest(request: ChatLinkRequest): void {
  untold.add(requestKey(request));
}

/** Whether `request` came from a link and is not told yet. */
export function hasChatLinkRequest(request: ChatLinkRequest): boolean {
  return untold.has(requestKey(request));
}

/** As `hasChatLinkRequest`, and counts it as told from now on. */
export function takeChatLinkRequest(request: ChatLinkRequest): boolean {
  return untold.delete(requestKey(request));
}
