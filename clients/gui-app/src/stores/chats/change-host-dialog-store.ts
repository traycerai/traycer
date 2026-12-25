import { create } from "zustand";
import type { ChatOfferSource } from "@/components/epic-canvas/renderers/use-chat-clone-offer";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";

export interface ChangeHostRequest {
  readonly chat: ChatOfferSource;
  readonly name: string;
  /** A host already picked in another control; `null` opens on the list. */
  readonly pickedHostId: string | null;
  /** Where the control stood in the phone shell. */
  readonly mobileTarget: MobileTileOpenTarget | null;
}

interface ChangeHostDialogState {
  readonly byTabId: Readonly<Record<string, ChangeHostRequest | undefined>>;
}

/**
 * The open Change host dialog of each task tab, which its surface draws. The
 * banner or tile it was opened from can go while a move waits for its host to
 * wake, and the wait must not go with it.
 */
export const useChangeHostDialogStore = create<ChangeHostDialogState>()(() => ({
  byTabId: {},
}));

/**
 * Another task tab's dialog for the same chat goes, whatever source it names: a
 * move still waiting there would move the chat a second time.
 */
export function openChangeHost(request: ChangeHostRequest): void {
  const { epicId, chatId, tabId } = request.chat;
  useChangeHostDialogStore.setState(({ byTabId }) => ({
    byTabId: {
      ...Object.fromEntries(
        Object.entries(byTabId).filter(
          ([, open]) =>
            open?.chat.epicId !== epicId || open.chat.chatId !== chatId,
        ),
      ),
      [tabId]: request,
    },
  }));
}

export function closeChangeHost(tabId: string): void {
  useChangeHostDialogStore.setState(({ byTabId }) => ({
    byTabId: { ...byTabId, [tabId]: undefined },
  }));
}
