import { create } from "zustand";

/**
 * Whether Settings is on screen, for the standing offers to wait behind it.
 * The toaster paints above every surface and is mounted outside the router, so
 * `OffersBehindSettingsBridge` tells it.
 */
export const useOffersBehindSettings = create<{ readonly behind: boolean }>(
  () => ({ behind: false }),
);
