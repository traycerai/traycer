import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import {
  narratorDialogOverApp,
  useHostReadinessController,
  useSurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { useMoveAskHoldsAnnouncements } from "@/components/settings/move/use-move-ask-holds-announcements";
import { useLoginImportAvailable } from "@/hooks/browser/use-login-import-available";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { useBrowserFocusStore } from "@/stores/settings/browser-focus-store";
import { useSystemTabModalApiPublished } from "@/stores/tabs/system-tab-modal-bridge";
import {
  isFeatureAnnouncementConsumed,
  useFeatureAnnouncementsStore,
} from "@/stores/settings/feature-announcements-store";

const LOGIN_IMPORT_ANNOUNCEMENT_TOAST_ID = "traycer-login-import-announcement";

/**
 * Tells a user who already finished onboarding that this release can import
 * their browser logins - once, ever, per install.
 *
 * The toast shows on the first launch where ALL of these hold, and showing
 * it claims the `login-import` announcement (`feature-announcements-store`)
 * so it never shows again - in this window or another:
 *
 * - the import is available here: a desktop with a browser bridge and saved
 *   logins ON (web and mobile have no jar to import into; with saving off
 *   the Settings row is disabled, and a toast leading to a disabled row is
 *   worse than none);
 * - the user is signed in and has COMPLETED onboarding - a fresh user meets
 *   feature in Getting started instead; first-run onboarding consumes the same id;
 * - the tour is not on screen (a replay from Settings), for the reason the
 *   session-import progress toast holds: a toast over the stage is noise;
 * - the window narrator does not own the frame with the app gated behind
 *   its dialog, where a toast renders dead (`pointer-events: none`) and
 *   could never be dismissed - the same predicate the app-update toast
 *   reads, so the two cannot disagree. Held, not dropped: the effect re-runs
 *   when the narrator releases;
 * - Settings is reachable: the system-tab modal API is published, so the
 *   action has somewhere to go (see `settingsReachable` below);
 * - this computer's move ask is not owed and its sheet is not open
 *   (`useMoveAskHoldsAnnouncements`): one ask at a time. Held, not a reason
 *   to dismiss, so it shows once the move is answered.
 *
 * The primary action arms the one-shot intent BEFORE navigating, so the row
 * that mounts on the General section finds it armed and opens the dialog;
 * "Later" just dismisses - the announcement is consumed either way. A gate
 * that closes while the toast is up - saving off, sign-out, the tour opening
 * - dismisses it, since it is permanent otherwise; see the effect.
 */
export function LoginImportAnnouncementController(): null {
  const available = useLoginImportAvailable();
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const onboardingComplete = useOnboardingStore(
    (state) => state.completedAt !== null,
  );
  const moveAskHolds = useMoveAskHoldsAnnouncements(
    signedIn && onboardingComplete,
  );
  const tourOpen = useOnboardingTourOpenStore((state) => state.open);
  const consumed = useFeatureAnnouncementsStore((state) =>
    isFeatureAnnouncementConsumed(state.consumed, "login-import"),
  );
  const claim = useFeatureAnnouncementsStore((state) => state.claim);
  // The action navigates to Settings through the system-tab modal API, which
  // `SystemTabModalHost` publishes only once it is mounted - behind
  // `HostReadyGate`, so on a cold launch the toast could otherwise show while
  // its action still no-ops: the toast would dismiss itself, consumed, with
  // Settings never opened and the intent left armed for a later visit. Held
  // until the API exists; the effect re-runs when it is published.
  const settingsReachable = useSystemTabModalApiPublished();
  const readiness = useSurfaceReadiness("default-host", null);
  const readinessController = useHostReadinessController();
  const narrated = narratorDialogOverApp({
    readiness,
    controller: readinessController,
    signedIn,
  });

  // Whether THIS controller put the toast up. `consumed` cannot stand in
  // for it: the claim flips it the moment the toast shows, and another
  // window's claim flips it with no toast here at all.
  const shownRef = useRef(false);
  // A claim is out: main answers it, and only one window is told it won.
  const claimingRef = useRef(false);
  // A claim won while a gate was closed: its toast shows once they all open,
  // since the claim can't be won again.
  const owedRef = useRef(false);
  // Whether the gates are open when the claim's answer arrives.
  const openRef = useRef(false);
  const open =
    available &&
    signedIn &&
    onboardingComplete &&
    !tourOpen &&
    !narrated &&
    settingsReachable &&
    !moveAskHolds;
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    // The toast is permanent, so a gate that closes after it is up takes it
    // down: saving turned off (the row its action leads to is disabled),
    // a sign-out, or the tour opening (a replay from Settings, where a toast over the stage is noise). Not
    // the narrator: that gate is transient, and a toast under its dialog is
    // inert rather than wrong - it comes back live when the dialog goes, the
    // same standing the app-update toast has. Gone is gone: the id is
    // claimed, so nothing re-shows it.
    if (shownRef.current && (!available || !signedIn || tourOpen)) {
      shownRef.current = false;
      toast.dismiss(LOGIN_IMPORT_ANNOUNCEMENT_TOAST_ID);
      return;
    }
    if (!open || claimingRef.current) return;
    const show = (): void => {
      shownRef.current = true;
      toast(
        <ActionToastContent
          toastId={LOGIN_IMPORT_ANNOUNCEMENT_TOAST_ID}
          eyebrow="New in this release"
          title="Your browser logins, in Traycer"
          description="Import the logins from the browser you already use, so agents work on those sites as you."
          actionLabel="Import logins…"
          onAction={() => {
            useBrowserFocusStore.getState().requestImportLogins();
            navigateToSettingsSection("browser");
          }}
          onLater={null}
        />,
        {
          id: LOGIN_IMPORT_ANNOUNCEMENT_TOAST_ID,
          description: null,
          duration: Infinity,
          cancel: null,
        },
      );
    };
    if (owedRef.current) {
      owedRef.current = false;
      show();
      return;
    }
    if (consumed) return;
    // A claim, not a consume: `consumed` above is this window's copy, and a
    // second window restored alongside this one holds its own. The main
    // process decides the claim against the install's record, so of two
    // windows that both get here exactly one shows the toast.
    claimingRef.current = true;
    void claim("login-import").then((won) => {
      claimingRef.current = false;
      if (!won) return;
      if (openRef.current) show();
      else owedRef.current = true;
    });
  }, [available, claim, consumed, open, signedIn, tourOpen]);

  return null;
}
