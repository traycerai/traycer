import { create } from "zustand";

interface HeldLandingStore {
  readonly heldTabIds: ReadonlySet<string>;
}

/**
 * The tabs whose empty canvas waits for a chat its landing may open. Such a
 * canvas shows that it is loading, not the opener it shows once nothing came.
 */
export const useHeldLandingStore = create<HeldLandingStore>(() => ({
  heldTabIds: new Set(),
}));

export function setLandingHeld(tabId: string, held: boolean): void {
  const next = new Set(useHeldLandingStore.getState().heldTabIds);
  if (held) next.add(tabId);
  else next.delete(tabId);
  useHeldLandingStore.setState({ heldTabIds: next });
}
