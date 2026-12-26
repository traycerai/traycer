import { useSyncExternalStore } from "react";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import {
  desktopSavedTabsPending,
  subscribeDesktopLandingAdmission,
} from "@/stores/tabs/desktop-landing-admission";

/**
 * Whether the open tabs are the ones this window saved. Its first load can end
 * before that: main names no tab until the window's account is agreed.
 */
export function useSavedTabsKnown(): boolean {
  const pending = useSyncExternalStore(
    subscribeDesktopLandingAdmission,
    desktopSavedTabsPending,
    desktopSavedTabsPending,
  );
  return useWindowsBridgeHydrated() && !pending;
}
