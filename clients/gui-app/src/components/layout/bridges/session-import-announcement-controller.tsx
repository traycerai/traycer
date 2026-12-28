import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import {
  narratorDialogOverApp,
  useHostReadinessController,
  useSurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { SessionImportDialog } from "@/components/session-import/session-import-dialog";
import { useMoveAskHoldsAnnouncements } from "@/components/settings/move/use-move-ask-holds-announcements";
import { useSessionImportAvailable } from "@/hooks/session-import/use-session-import-available";
import {
  useStreamMethodSupport,
  useWsStreamClient,
} from "@/lib/host/stream-runtime-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import {
  isFeatureAnnouncementConsumed,
  useFeatureAnnouncementsStore,
} from "@/stores/settings/feature-announcements-store";

const SESSION_IMPORT_ANNOUNCEMENT_TOAST_ID =
  "traycer-session-import-announcement";

/**
 * Tells a user who already finished onboarding that this release can import
 * the work they started in other coding agents - once, ever, per install.
 *
 * The same shape as `LoginImportAnnouncementController`, with two
 * differences. The action opens the import wizard RIGHT HERE, as a dialog
 * under the app-wide stream binding (the active host, the one the home
 * screen's terminal lands on), rather than navigating to Settings through a
 * one-shot intent - the wizard is self-contained and needs no row to land
 * on. And the tour never consumes the id on its own finish: only mounting
 * the wizard does (`SessionImportWizard`), so a user who skipped the tour
 * before its import act still gets this toast, which is the point of it.
 *
 * The toast shows on the first launch where ALL of these hold, and showing
 * it claims the `session-import` announcement (`feature-announcements-store`)
 * so it never shows again, in this window or another:
 *
 * - the bound host can import sessions (`useSessionImportAvailable`; a host
 *   that predates the feature hides the row, so a toast leading to nothing
 *   would be worse than none);
 * - the user is signed in and has COMPLETED onboarding - a fresh user meets
 *   the feature as the tour's last act instead, which consumes the same id;
 * - the tour is not on screen (a replay from Settings), for the reason the
 *   session-import progress toast holds: a toast over the stage is noise -
 *   and neither is the first-task guide, which is that tour continued over
 *   the real app, and whose coachmark asks for the next move by itself;
 * - the window narrator does not own the frame with the app gated behind
 *   its dialog, where a toast renders dead (`pointer-events: none`) and
 *   could never be dismissed - the same predicate the app-update toast
 *   reads. Held, not dropped: the effect re-runs when the narrator releases;
 * - the app-wide stream client is live, so the dialog the action opens has a
 *   host to scan. Held, never a reason to dismiss: a reconnect is transient,
 *   and the claim is permanent;
 * - this computer's move ask is not owed and its sheet is not open
 *   (`useMoveAskHoldsAnnouncements`): one ask at a time. Held, not a reason
 *   to dismiss, so it shows once the move is answered.
 *
 * "Later" just dismisses - the announcement is consumed either way. A gate
 * that closes while the toast is up - the host losing the capability,
 * sign-out, the tour or the first-task guide starting - dismisses it, since
 * it is permanent otherwise; see the effect.
 */
export function SessionImportAnnouncementController(): ReactNode {
  const available = useSessionImportAvailable();
  // The CLAIM needs a firmer answer than `available`. That predicate treats
  // the pre-handshake "unknown" as available on purpose, so a Settings row
  // does not blink away during a reconnect - but a claim is permanent, and
  // one made against an older host during that window shows a toast the
  // next render dismisses while the install's record stays "announced".
  // Nothing then ever announces the feature, however capable a later host
  // is. So the toast is held until negotiation has said "supported".
  const supported =
    useStreamMethodSupport("sessionImport.scan") === "supported";
  const streamLive = useWsStreamClient() !== null;
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const onboardingComplete = useOnboardingStore(
    (state) => state.completedAt !== null,
  );
  const moveAskHolds = useMoveAskHoldsAnnouncements(
    signedIn && onboardingComplete,
  );
  const tourOpen = useOnboardingTourOpenStore((state) => state.open);
  // The first-task guide is the tour's own last act, continued over the real
  // app, and it reads the same way: a permanent toast beside a coachmark is
  // two things asking for the next move at once.
  const guideActive = useFirstTaskGuideStore(
    (state) => state.status === "active",
  );
  const consumed = useFeatureAnnouncementsStore((state) =>
    isFeatureAnnouncementConsumed(state.consumed, "session-import"),
  );
  const claim = useFeatureAnnouncementsStore((state) => state.claim);
  const readiness = useSurfaceReadiness("default-host", null);
  const readinessController = useHostReadinessController();
  const narrated = narratorDialogOverApp({
    readiness,
    controller: readinessController,
    signedIn,
  });
  // The gates that only hold the toast back and never take it down: each is
  // transient (the narrator, a stream drop, negotiation still answering) or
  // is settled later (the move ask), and the claim waits for all of them.
  const held = narrated || !streamLive || !supported || moveAskHolds;
  const [dialogOpen, setDialogOpen] = useState(false);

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
    !guideActive &&
    !held;
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    // The toast is permanent, so a gate that closes after it is up takes it
    // down: the host losing the capability (a swap to an older host), a
    // sign-out, or the tour opening (a replay from Settings, which shows the
    // same feature as an act, and a toast over the stage is noise) - the
    // first-task guide activating is the same story on the real app. Not the
    // narrator or a stream drop: both are transient, and a toast under a
    // dialog is inert rather than wrong. Gone is gone: the id is claimed, so
    // nothing re-shows it.
    if (
      shownRef.current &&
      (!available || !signedIn || tourOpen || guideActive)
    ) {
      shownRef.current = false;
      toast.dismiss(SESSION_IMPORT_ANNOUNCEMENT_TOAST_ID);
      return;
    }
    if (!open || claimingRef.current) return;
    const show = (): void => {
      shownRef.current = true;
      toast(
        <ActionToastContent
          toastId={SESSION_IMPORT_ANNOUNCEMENT_TOAST_ID}
          eyebrow="New in this release"
          title="Import sessions from other coding agents"
          description="Import work you started in other coding agents and keep going within Traycer."
          actionLabel="Import work…"
          onAction={() => {
            setDialogOpen(true);
          }}
          onLater={null}
        />,
        {
          id: SESSION_IMPORT_ANNOUNCEMENT_TOAST_ID,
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
    void claim("session-import").then((won) => {
      claimingRef.current = false;
      if (!won) return;
      if (openRef.current) show();
      else owedRef.current = true;
    });
  }, [available, claim, consumed, guideActive, open, signedIn, tourOpen]);

  if (!dialogOpen) return null;
  return (
    <SessionImportDialog
      onClose={() => {
        setDialogOpen(false);
      }}
      // The dialog captures the active host once when it opens.
      initialHostId={null}
    />
  );
}
