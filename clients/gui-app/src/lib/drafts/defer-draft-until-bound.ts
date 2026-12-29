import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  desktopLandingAdmission,
  desktopSavedTabsPending,
  subscribeDesktopLandingAdmission,
} from "@/stores/tabs/desktop-landing-admission";

/**
 * Binding replaces the whole draft list. Keep the gesture (including any
 * prefill) outside it until this window shows the requesting account's tabs.
 * A sign-out, account switch or bridge teardown retires the request.
 */
export function deferDraftUntilBound(open: () => void): boolean {
  if (!desktopSavedTabsPending()) return false;
  const account = accountUserId(useAuthStore.getState());
  if (account === null) return true;

  const stopAuth = useAuthStore.subscribe((state) => {
    if (accountUserId(state) !== account) stop();
  });
  // The bridge has installed the draft list and tab layout. Act before it
  // publishes the route, or /draft/new can mint a second, blank draft.
  const stopTabs = subscribeDesktopLandingAdmission(() => {
    if (desktopSavedTabsPending()) return;
    stop();
    if (
      desktopLandingAdmission().applied !== null &&
      accountUserId(useAuthStore.getState()) === account
    )
      open();
  });
  function stop(): void {
    stopAuth();
    stopTabs();
  }
  return true;
}
