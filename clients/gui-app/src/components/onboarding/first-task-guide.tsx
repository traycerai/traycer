import { lazy, Suspense, useEffect, type RefObject } from "react";
import { toast } from "sonner";
import {
  captureOnboardingReminderIdentity,
  markMoveInvitationAnswered,
  markMoveInvitationShown,
  moveInvitationIsOutstanding,
  MOVE_INVITATION_TOAST_ID,
  ONBOARDING_REMINDER_TOAST_ID,
} from "@/lib/toast/onboarding-reminder-toast";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import {
  useOnboardingStore,
  onboardingCompletedCount,
  onboardingGuideCount,
} from "@/stores/onboarding/onboarding-store";
import { readShortLandscape } from "@/hooks/ui/use-short-landscape";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useSessionImportRunStore } from "@/stores/session-import/session-import-run-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { providerSetUp } from "@/components/onboarding/set-up-personal";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useThisComputer } from "@/components/settings/move/this-computer";
import { useThisComputersMove } from "@/components/settings/move/use-this-computers-move";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";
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
 * page's toasts say their line and leave, and come back the next time the page
 * opens.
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

/**
 * The Start toast. The move's invitation is asked once on a computer that
 * runs its own settings, worded as the Getting started card is, and only once
 * a coding agent is signed in there: until then a sign-in is the next step.

 * Once answered, the card is the only place it waits. A computer that runs a
 * team's settings (`team`) or has moved is never asked.
 */
function GettingStartedToast() {
  const computer = useThisComputer();
  const completedAt = useOnboardingStore((state) => state.completedAt);
  const invitationAnswered = useOnboardingStore(
    (state) => state.moveInvitationAnswered,
  );
  const remindersOn = completedAt !== null;
  const move = useThisComputersMove(computer, remindersOn);
  const asksToMove = move === "not_moved" && !invitationAnswered;
  const providers = useProvidersListForClient(computer.client, {
    enabled: asksToMove,
    subscribed: asksToMove,
  });
  // No toast until the status answers, so none shows for a moment before
  // another replaces it.
  if (move === "pending") return null;
  if (asksToMove && providers.isLoading) return null;
  const moveTarget =
    asksToMove &&
    computer.hostId !== null &&
    providers.data !== undefined &&
    providerSetUp(providers.data.providers)
      ? { hostId: computer.hostId, hostName: computer.hostName }
      : null;
  return <StartToast completedAt={completedAt} moveTarget={moveTarget} />;
}

/**
 * The Start page's two toasts, under two ids: the move's invitation while
 * this computer runs its own settings and the person has not answered it,
 * and the setup reminder otherwise. The invitation wins while there is one - two things asking for
 * the next move at once is noise - and the reminder is held back for as long
 * as one has been shown and not answered.
 *
 * Once shown, the invitation stands until the person presses it, answers
 * Later, or ×s it, or on a phone on its side until its time runs out, which is
 * no answer: it asks again the next time the Start page opens. An answer is
 * kept on this desktop (`moveInvitationAnswered`) and settles the reminder
 * too, so nothing new appears after it. A status that stops naming a move - a host swap, a version
 * without the planes, a move accepted elsewhere - is not an answer from the
 * person: it neither withdraws the invitation nor lets the reminder take its
 * place. Both effects live here, the invitation's first, so the reminder's
 * reads an invitation shown on an earlier render - and the fact that one is
 * outstanding lives with the toast's identity rather than here, because the
 * toast outlives this component: the Start page is left and comes back while
 * the invitation stays up.
 */
function StartToast(props: {
  readonly completedAt: number | null;
  readonly moveTarget: MoveSheetTarget | null;
}) {
  const { completedAt } = props;
  const hostId = props.moveTarget?.hostId ?? null;
  const hostName = props.moveTarget?.hostName ?? null;
  const dismissed = useOnboardingStore((state) => state.setupReminderDismissed);
  const dismiss = useOnboardingStore((state) => state.dismissSetupReminder);
  const answerInvitation = useOnboardingStore(
    (state) => state.answerMoveInvitation,
  );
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
    if (hostId === null || hostName === null) return;
    markMoveInvitationShown();
    const identityIsCurrent = captureOnboardingReminderIdentity();
    const answer = (): void => {
      markMoveInvitationAnswered();
      answerInvitation();
      dismiss();
    };
    // The import announcement's component and call shape
    // (`session-import-announcement-controller.tsx`): the action, its own
    // Later and sonner's ×, each of which records the answer. Outside a phone
    // on its side it does not time out, and a sign-out retires it
    // (`retireOnboardingReminder`).
    toast(
      <ActionToastContent
        toastId={MOVE_INVITATION_TOAST_ID}
        eyebrow={null}
        title={GETTING_STARTED.definitions.move.label}
        description={GETTING_STARTED.definitions.move.description ?? ""}
        actionLabel="Move to Personal"
        onAction={() => {
          if (!identityIsCurrent()) return;
          answer();
          openMoveDialog({
            hostId,
            from: "local",
            to: { kind: "personal" },
          });
        }}
        onLater={() => {
          if (!identityIsCurrent()) return;
          answer();
          toast("You can move it later in Settings › Getting started.", {
            id: MOVE_WAITS_TOAST_ID,
          });
        }}
      />,
      {
        id: MOVE_INVITATION_TOAST_ID,
        description: null,
        duration: startToastDuration(),
        cancel: null,
        onDismiss: () => {
          if (identityIsCurrent()) answer();
        },
        // Off the screen, so it no longer holds the reminder back, and
        // nothing the person said is recorded.
        onAutoClose: () => {
          if (identityIsCurrent()) markMoveInvitationAnswered();
        },
      },
    );
  }, [answerInvitation, dismiss, hostId, hostName]);
  useEffect(() => {
    if (completedAt === null || dismissed) return;
    if (remaining === 0) return;
    // An invitation on screen is the thing being asked; the reminder waits
    // for it to be answered, whatever the status says by now and whether or
    // not this instance is the one that published it.
    if (hostId !== null || moveInvitationIsOutstanding()) return;
    let mounted = true;
    const id = ONBOARDING_REMINDER_TOAST_ID;
    const identityIsCurrent = captureOnboardingReminderIdentity();
    toast("Finish setting up", {
      id,
      // `text-pretty` rather than the default: on a phone this line wraps, and
      // the old sentence left "Getting started." alone on a second line with a
      // ›-separated path the user cannot tap. Shorter copy, and the wrap is
      // balanced where it does happen.
      description: (
        <span className="text-pretty">The steps are in Settings.</span>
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
  }, [completedAt, remaining, dismissed, dismiss, hostId]);
  return null;
}
