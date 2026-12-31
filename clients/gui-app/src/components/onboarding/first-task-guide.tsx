import { useWindowMove } from "@/hooks/host/use-window-move";
import { lazy, Suspense, useEffect, type RefObject } from "react";
import { toast } from "sonner";
import {
  publishOnboardingToast,
  useMoveInvitationPublication,
  useMoveInvitationIsOutstanding,
} from "@/lib/toast/onboarding-reminder-toast";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { OfferToastContent } from "@/components/layout/bridges/offer-toast-content";
import {
  useOnboardingStore,
  onboardingCompletedCount,
  onboardingGuideCount,
} from "@/stores/onboarding/onboarding-store";
import { readShortLandscape } from "@/hooks/ui/use-short-landscape";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useSessionImportRunStore } from "@/stores/session-import/session-import-run-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import {
  type ThisComputer,
  useThisComputer,
} from "@/components/settings/move/this-computer";
import { useThisComputersMove } from "@/components/settings/move/use-this-computers-move";
import {
  useMoveInvitation,
  useMoveInvitationForMove,
} from "@/components/settings/move/use-move-invitation";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { isMobileApp } from "@/lib/mobile-app";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useSystemTabModalApiPublished } from "@/stores/tabs/system-tab-modal-bridge";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";

export function FirstTaskImportBridge() {
  useEffect(() => {
    const observe = (): void =>
      useFirstTaskGuideStore
        .getState()
        .observeImports(useSessionImportRunStore.getState());
    observe();
    return useSessionImportRunStore.subscribe(observe);
  }, []);
  return null;
}

const MOVE_WAITS_TOAST_ID = "traycer-move-waits";
const SHORT_LANDSCAPE_REMINDER_MS = 8000;

/**
 * A phone on its side has no room to spare for a card that waits: the Start
 * page's reminder comes back the next time the page opens.
 */
function startToastDuration(): number {
  return readShortLandscape() ? SHORT_LANDSCAPE_REMINDER_MS : Infinity;
}

const LandingGuide = lazy(() =>
  import("./first-task-landing-guide").then((module) => ({
    default: module.FirstTaskLandingGuide,
  })),
);
const ChatGuide = lazy(() =>
  import("./first-task-landing-guide").then((module) => ({
    default: module.FirstTaskChatGuide,
  })),
);

export function FirstTaskLandingGuide(props: {
  readonly enabled: boolean;
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly workspaceFolders: readonly string[] | null;
}) {
  const active = useFirstTaskGuideStore((state) => state.status === "active");
  if (!props.enabled) return null;
  if (!active) return <GettingStartedToast />;
  return (
    <Suspense fallback={null}>
      <LandingGuide
        rootRef={props.rootRef}
        workspaceFolders={props.workspaceFolders}
      />
    </Suspense>
  );
}

export function FirstTaskChatGuide(props: {
  /** Kept while the task is behind the screen, where no guide shows. */
  readonly enabled: boolean;
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly hostId: string | null;
  readonly chatId: string;
}) {
  const active = useFirstTaskGuideStore((state) => state.status === "active");
  const visible = usePaneVisible();
  if (!active || !props.enabled || !visible) return null;
  return (
    <Suspense fallback={null}>
      <ChatGuide
        rootRef={props.rootRef}
        hostId={props.hostId}
        chatId={props.chatId}
      />
    </Suspense>
  );
}

function useCanPresentMoveInvitation(): boolean {
  // The local host can answer while What's new is still loading. The modal
  // host mounts alongside the move sheet once the app takes over.
  const canPresent = useSystemTabModalApiPublished();
  const guide = useFirstTaskGuideStore((state) => state.status === "active");
  const tour = useOnboardingTourOpenStore((state) => state.open);
  // Reopening from the menu leaves the modal host mounted. The tour flag
  // only goes up once the page has loaded.
  const overApp = useWhatsNewStore((state) => state.phase === "over-app");
  return canPresent && !guide && !tour && !overApp;
}

export function MoveInvitationToastController() {
  const userId = useAuthStore(signedInUserId);
  const eligible = useOnboardingStore(
    (state) => state.completedAt !== null && !state.moveInvitationAnswered,
  );
  if (userId === null || !eligible || isMobileApp()) return null;
  return <MoveInvitationToast key={userId} userId={userId} />;
}

function useMoveInvitationHostReady({ hostId, client }: ThisComputer): boolean {
  const { canExecute } = useReactiveHostReadiness(client);
  const supported = useHostSupportsMethod(hostId, "environment.status");
  const entry = useHostDirectoryEntry(hostId);
  // While working on a remote task nothing else may contact this computer.
  // The status read itself waits for a handshake that advertises it.
  useHostCapabilityProbe({
    client,
    stale: !supported && canExecute,
    incarnation: [entry?.version ?? null, entry?.transportDialability ?? null],
  });
  return canExecute && supported;
}

function MoveInvitationToast({ userId }: { readonly userId: string }) {
  const computer = useThisComputer();
  const { hostId } = computer;
  const move = useThisComputersMove(computer, true);
  const invitation = useMoveInvitationForMove(computer, move);
  const ready = useMoveInvitationHostReady(computer);
  const canPresent = useCanPresentMoveInvitation();

  // A restart retains the local id. Keep an existing offer through the gap,
  // but wait for this computer's answer before putting up a new one.
  const publication = useMoveInvitationPublication();
  const sameComputer =
    publication?.userId === userId && publication.hostId === hostId;
  const waiting =
    !ready || invitation === "pending" || invitation === "unavailable";
  // The registry can establish team ownership even while the host is down.
  const withdrawn = move === "team" || move === "moving" || move === "moved";
  const show = waiting
    ? sameComputer && !withdrawn
    : invitation === "asked" && (sameComputer || canPresent);
  const answerInvitation = useOnboardingStore(
    (state) => state.answerMoveInvitation,
  );
  useEffect(() => {
    if (!show || hostId === null) return;
    const card = publishOnboardingToast("invitation", userId, hostId);
    const answer = (): boolean => {
      if (!card.current()) return false;
      card.retire();
      answerInvitation();
      return true;
    };
    toast(
      <OfferToastContent
        toastId={card.id}
        eyebrow={null}
        title={GETTING_STARTED.definitions.move.label}
        description={GETTING_STARTED.definitions.move.description ?? ""}
        actionLabel="Move to Personal"
        onAction={() => {
          if (!answer()) return;
          openMoveDialog({
            hostId,
            from: "local",
            to: { kind: "personal" },
          });
        }}
        onLater={() => {
          if (!answer()) return;
          toast("You can move it later in Settings › Getting started.", {
            id: MOVE_WAITS_TOAST_ID,
          });
        }}
      />,
      {
        id: card.id,
        description: null,
        duration: Infinity,
        cancel: null,
        onDismiss: answer,
      },
    );
    return card.retire;
  }, [answerInvitation, hostId, show, userId]);
  return null;
}

function GettingStartedToast() {
  const userId = useAuthStore(signedInUserId);
  const computer = useThisComputer();
  const moving = useWindowMove(computer.hostId);
  const completedAt = useOnboardingStore((state) => state.completedAt);
  const invitation = useMoveInvitation(computer, completedAt !== null);
  const outstanding = useMoveInvitationIsOutstanding();
  const dismissed = useOnboardingStore((state) => state.setupReminderDismissed);
  const dismiss = useOnboardingStore((state) => state.dismissSetupReminder);
  // Availability, not just completion: a guide this build cannot offer would
  // otherwise leave a nudge that can never be satisfied, pointing at a card
  // that cannot be opened.
  const browserView = useRunnerHostOrNull()?.browserView ?? null;
  const shell = { browserView: browserView !== null };
  const complete = useOnboardingStore((state) =>
    onboardingCompletedCount(state, shell),
  );
  const remaining = onboardingGuideCount(shell) - complete;
  useEffect(() => {
    if (moving || completedAt === null || dismissed) return;
    if (remaining === 0) return;
    if (invitation !== "not_asked" || outstanding) return;
    const card = publishOnboardingToast("reminder", userId, computer.hostId);
    toast("Getting started", {
      id: card.id,
      description: (
        <span className="text-pretty">Your setup steps are in Settings.</span>
      ),
      duration: startToastDuration(),
      closeButton: true,
      onDismiss: () => {
        if (card.current()) dismiss();
      },
      action: {
        label: "Open",
        onClick: () => {
          if (!card.current()) return;
          dismiss();
          navigateToSettingsSection("getting-started");
        },
      },
    });
    return card.retire;
  }, [
    moving,
    completedAt,
    remaining,
    dismissed,
    dismiss,
    invitation,
    outstanding,
    userId,
    computer.hostId,
  ]);
  return null;
}
