import {
  lazy,
  Suspense,
  useEffect,
  useSyncExternalStore,
  type ComponentProps,
  type RefObject,
} from "react";
import { toast } from "sonner";
import {
  captureOnboardingReminderIdentity,
  markMoveInvitationAnswered,
  markMoveInvitationShown,
  moveInvitationIsOutstanding,
  useMoveInvitationIsOutstanding,
  MOVE_INVITATION_TOAST_ID,
  ONBOARDING_REMINDER_TOAST_ID,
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
import { useThisComputer } from "@/components/settings/move/this-computer";
import { useMoveInvitation } from "@/components/settings/move/use-move-invitation";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import {
  openDialogSurfaces,
  subscribeDialogSurfaces,
} from "@/components/ui/dialog-surfaces";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { isMobileApp } from "@/lib/mobile-app";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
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

/** Keep the same offer behind a dialog. Dismissing it would count as ×. */
function MoveOffer(props: ComponentProps<typeof OfferToastContent>) {
  const behind = useSyncExternalStore(
    subscribeDialogSurfaces,
    () => openDialogSurfaces().length > 0,
  );
  return (
    <div data-offer-behind={behind}>
      <OfferToastContent {...props} />
    </div>
  );
}

export function MoveInvitationToastController() {
  const userId = useAuthStore(signedInUserId);
  const eligible = useOnboardingStore(
    (state) => state.completedAt !== null && !state.moveInvitationAnswered,
  );
  const guideActive = useFirstTaskGuideStore(
    (state) => state.status === "active",
  );
  const tourOpen = useOnboardingTourOpenStore((state) => state.open);
  if (userId === null || !eligible || guideActive || tourOpen || isMobileApp())
    return null;
  return <MoveInvitationToast key={userId} />;
}

function MoveInvitationToast() {
  const computer = useThisComputer();
  const { hostId, client } = computer;
  const invitation = useMoveInvitation(computer, true);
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

  // A restart retains the local id. Keep an existing offer through the gap,
  // but wait for this computer's answer before putting up a new one.
  const outstanding = useMoveInvitationIsOutstanding();
  const show =
    !canExecute || !supported || invitation === "pending"
      ? outstanding
      : invitation === "asked";
  const dismiss = useOnboardingStore((state) => state.dismissSetupReminder);
  const answerInvitation = useOnboardingStore(
    (state) => state.answerMoveInvitation,
  );
  useEffect(() => {
    if (!show || hostId === null) return;
    let mounted = true;
    markMoveInvitationShown();
    const identityIsCurrent = captureOnboardingReminderIdentity();
    const answer = (): void => {
      if (!moveInvitationIsOutstanding()) return;
      markMoveInvitationAnswered();
      answerInvitation();
      dismiss();
    };
    toast(
      <MoveOffer
        toastId={MOVE_INVITATION_TOAST_ID}
        eyebrow={null}
        title={GETTING_STARTED.definitions.move.label}
        description={GETTING_STARTED.definitions.move.description ?? ""}
        actionLabel="Move to Personal"
        onAction={() => {
          if (!mounted || !identityIsCurrent()) return;
          answer();
          openMoveDialog({
            hostId,
            from: "local",
            to: { kind: "personal" },
          });
        }}
        onLater={() => {
          if (!mounted || !identityIsCurrent()) return;
          answer();
          toast("You can move it later in Settings › Getting started.", {
            id: MOVE_WAITS_TOAST_ID,
          });
        }}
      />,
      {
        id: MOVE_INVITATION_TOAST_ID,
        description: null,
        duration: Infinity,
        cancel: null,
        onDismiss: () => {
          if (mounted && identityIsCurrent()) answer();
        },
      },
    );
    return () => {
      // Sonner calls onDismiss for programmatic removal as well.
      mounted = false;
      markMoveInvitationAnswered();
      toast.dismiss(MOVE_INVITATION_TOAST_ID);
    };
  }, [answerInvitation, dismiss, hostId, show]);
  return null;
}

function GettingStartedToast() {
  const computer = useThisComputer();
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
    if (completedAt === null || dismissed) return;
    if (remaining === 0) return;
    if (invitation !== "not_asked" || outstanding) return;
    let mounted = true;
    const id = ONBOARDING_REMINDER_TOAST_ID;
    const identityIsCurrent = captureOnboardingReminderIdentity();
    toast("Getting started", {
      id,
      // `text-pretty` rather than the default: on a phone this line wraps, and
      // the old sentence left "Getting started." alone on a second line with a
      // ›-separated path the user cannot tap. Shorter copy, and the wrap is
      // balanced where it does happen.
      description: (
        <span className="text-pretty">Your setup steps are in Settings.</span>
      ),
      duration: startToastDuration(),
      closeButton: true,
      onDismiss: () => {
        if (mounted && identityIsCurrent()) dismiss();
      },
      action: {
        label: "Open",
        onClick: () => {
          if (!identityIsCurrent()) return;
          dismiss();
          navigateToSettingsSection("getting-started");
        },
      },
    });
    return () => {
      mounted = false;
      toast.dismiss(id);
    };
  }, [completedAt, remaining, dismissed, dismiss, invitation, outstanding]);
  return null;
}
