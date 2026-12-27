import type { RequestedChat } from "@/lib/canvas/tile-open/chat-placement";
import {
  askChatPublication,
  UNANSWERED_PUBLICATION,
  type ChatPublication,
} from "@/lib/chats/chat-publication";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

interface WaitingChatOpen {
  /** What runs once the chat has opened. */
  readonly afterwards: Array<() => void>;
}

/** The one open each header tab waits with. */
const waiting = new Map<string, WaitingChatOpen>();

/**
 * Holds an open in the header tab `tabId` until `chat`'s computer has said
 * which id its copy is under, or that it cannot say. Dropped when the person
 * opens something else there ({@link dropWaitingChatOpen}) or closes the header
 * tab. The same chat pressed again shares the question, and opens once.
 */
export function waitForPublication(
  tabId: string,
  chat: RequestedChat,
  open: (publication: ChatPublication) => void,
): void {
  const mine: WaitingChatOpen = { afterwards: [] };
  waiting.set(tabId, mine);
  const { ownerUserId } = chat;
  const asked =
    ownerUserId === null
      ? Promise.resolve(UNANSWERED_PUBLICATION)
      : askChatPublication({ ...chat, ownerUserId });
  void asked.then((publication) => {
    if (waiting.get(tabId) !== mine) return;
    waiting.delete(tabId);
    if (!useEpicCanvasStore.getState().openTabOrder.includes(tabId)) return;
    open(publication);
    for (const run of mine.afterwards) run();
  });
}

/** The person opens something in `tabId`: what waited there opens no more. */
export function dropWaitingChatOpen(tabId: string): void {
  waiting.delete(tabId);
}

/**
 * Runs `run` once the chat just asked for in `tabId` has opened: at once, as a
 * rule, and never where its open is dropped.
 */
export function afterChatOpens(tabId: string, run: () => void): void {
  const held = waiting.get(tabId);
  if (held === undefined) run();
  else held.afterwards.push(run);
}
