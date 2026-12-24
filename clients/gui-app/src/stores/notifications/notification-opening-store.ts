import { create } from "zustand";

interface NotificationOpeningState {
  /**
   * The notice whose press is still learning what it can open. Its row shows
   * the wait and a second press on it does nothing. A press on another notice
   * takes its place, and a notice no longer named here opens nothing.
   */
  readonly feedId: string | null;
}

export const useNotificationOpeningStore = create<NotificationOpeningState>(
  () => ({ feedId: null }),
);
