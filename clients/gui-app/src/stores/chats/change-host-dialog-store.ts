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
  readonly request: ChangeHostRequest | null;
}

/**
 * The chat whose Change host dialog is open. One per window: the task surface
 * of its tab draws it. The banner or tile it was opened from can go while a
 * move waits for its host to wake, and the wait must not go with it.
 */
export const useChangeHostDialogStore = create<ChangeHostDialogState>()(() => ({
  request: null,
}));

export function openChangeHost(request: ChangeHostRequest): void {
  useChangeHostDialogStore.setState({ request });
}

export function closeChangeHost(): void {
  useChangeHostDialogStore.setState({ request: null });
}
