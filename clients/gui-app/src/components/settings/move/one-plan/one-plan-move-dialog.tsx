import { githubKeyInPlan } from "@/components/settings/move/connector-labels";
import { useMoveGithubLogins } from "@/components/settings/move/use-move-github-logins";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  notifyManager,
  useQueryClient,
  type QueryCache,
} from "@tanstack/react-query";
import { toast } from "sonner";
import {
  NEEDS_CONNECTION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  OnePlanMovePlacedElsewhereError,
  OnePlanMovePlanStaleError,
} from "@traycer-clients/shared/environment/one-plan-move";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
import type { MoveDirection } from "@traycer/protocol/environment/move-plan";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentMovePersonalProfile } from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentMoveProfileResult } from "@traycer/protocol/host/environment-schemas";
import {
  providerProfileSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { profileAuthStatusText } from "@/components/providers/provider-profile-model";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import {
  HostScopeGate,
  UnreachableNotice,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  unreachableNoticeTitle,
  vanishedNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import {
  useNamedHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import {
  hasActiveMoveForHost,
  useSettingsEnvironmentPickStore,
  type PendingMove,
} from "@/stores/settings/settings-environment-pick-store";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { MoveDestinationPicker } from "@/components/settings/move/one-plan/move-destination-picker";
import {
  computerPlacement,
  placementAfterRefusal,
  type ComputerPlacement,
} from "@/components/settings/move/one-plan/move-placement";
import {
  buildMoveReview,
  choosableRows,
  destinationLabel,
  personalMoveIntro,
  plannedMoveCount,
  type MoveReviewDestination,
} from "@/components/settings/move/one-plan/move-review-model";
import {
  MoveIntro,
  OnePlanMoveDialogFrame,
  OnePlanMoveReviewView,
} from "@/components/settings/move/one-plan/one-plan-move-review";
import { PersonalLeaveAccounts } from "@/components/settings/move/personal-leave-accounts";
import {
  PERSONAL_LEAVE_GUIDANCE,
  personalLeaveSignInNotKept,
} from "@/components/settings/move/personal-leave-copy";
import {
  personalLeaveAddress,
  type PersonalLeaveAccountState,
  type PersonalLeaveAccountStates,
} from "@/components/settings/move/personal-leave-model";
import { PersonalLeaveSignIn } from "@/components/settings/move/personal-leave-sign-in";
import { StopSharingSession } from "@/components/settings/move/stop-sharing-session";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  personalLeaveSignIns,
  requirePersonalLeaveSupport,
  usePersonalLeaveAccounts,
  usePersonalLeaveProviders,
  usePersonalLeaveSupport,
} from "@/components/settings/move/use-personal-leave";
import { ClaimRunningWork } from "@/components/settings/team/claim-running-work";
import { TeamTransferWarning } from "@/components/settings/move/one-plan/team-transfer-warning";
import { GIVE_RESTARTS } from "@/components/settings/panels/team-give-copy";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useEnvironmentHostLists,
  type EnvironmentHostLists,
} from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  environmentCloudQuery,
} from "@/hooks/environment/use-environment-cloud";
import { hostListKeyIdentity } from "@/hooks/environment/environment-host-list-key";
import {
  moveDirectionOf,
  useMoveHost,
  useOnePlanMoveConfirmMutation,
  useOnePlanMoveMode,
  useOnePlanMovePlanQuery,
  type OnePlanMoveMode,
  type OnePlanMoveOutcome,
  type OnePlanMoveReading,
  type PlacementReadFence,
} from "@/hooks/environment/use-one-plan-move";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useProvidersAwaitLoginForClient } from "@/hooks/providers/use-providers-await-login-mutation";
import { computerNeedsConnection } from "@/lib/environment/computer-needs-connection";
import { compareAscending } from "@/lib/compare-ascending";
import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { providerDisplayName } from "@/lib/provider-ordering";
import { hostQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  reviewedDestination,
  useOnePlanMoveStore,
  type MoveDestination,
  type MoveDialogRequest,
} from "@/stores/settings/one-plan-move-store";
import {
  useFencedCatalog,
  ZERO_PLACEMENT_BASELINE,
} from "./use-fenced-catalog";
import { useStopNotesStore } from "@/stores/settings/stop-notes-store";

interface PendingProfileEntry {
  readonly userId: string;
  readonly hostId: string;
  readonly row: EnvironmentMovePersonalProfile;
}

const SIGN_INS_STALE_NOTICE =
  "A sign-in expired before the move ran. Sign in again or skip it to continue.";
const LEAVE_PREVIEW_FAILED_MESSAGE =
  "Could not read provider sign-ins on this computer.";
const EMPTY_ENV_LIST_PARAMS = {};

/**
 * The unified one-plan move dialog ("Move to Personal…" / "Move to…"),
 * mounted once app-wide in `EnvironmentSheetsHost`. Every route renders the
 * rows authn's `move-plan` returned and confirms that reading with the person's choices.
 */
export function OnePlanMoveDialog(): ReactNode {
  const request = useOnePlanMoveStore((state) => state.request);
  const close = useOnePlanMoveStore((state) => state.close);
  const userId = useAuthStore(signedInUserId);
  const [pendingProfiles, setPendingProfiles] = useState<
    readonly PendingProfileEntry[]
  >([]);
  // Verification can pause without changing identity. Retire the review
  // and its pending installations only when the account itself changes.
  useLayoutEffect(
    () =>
      useAuthStore.subscribe((next, previous) => {
        if (
          previous.contextMetadata === null ||
          next.contextMetadata?.userId === previous.contextMetadata.userId
        )
          return;
        setPendingProfiles([]);
        if (useOnePlanMoveStore.getState().request !== null) close();
      }),
    [close],
  );
  const onPendingDone = useCallback((hostId: string, address: string): void => {
    setPendingProfiles((current) =>
      current.filter(
        (entry) =>
          entry.hostId !== hostId ||
          personalLeaveAddress(entry.row) !== address,
      ),
    );
  }, []);
  const onPending = useCallback(
    (hostId: string, rows: readonly EnvironmentMovePersonalProfile[]): void => {
      if (userId === null || rows.length === 0) return;
      setPendingProfiles((current) => [
        ...current,
        ...rows.map((row) => ({ userId, hostId, row })),
      ]);
    },
    [userId],
  );

  return (
    <>
      {request === null ? null : (
        <OpenOnePlanMoveDialog
          key={`${request.hostId}:${String(request.opening)}`}
          request={request}
          onClose={close}
          onPending={onPending}
        />
      )}
      {pendingProfiles
        .filter((entry) => entry.userId === userId)
        .map((entry) => (
          <PendingOnePlanLeaveSignIn
            key={`${entry.userId}:${entry.hostId}:${personalLeaveAddress(entry.row)}`}
            userId={entry.userId}
            hostId={entry.hostId}
            row={entry.row}
            onDone={onPendingDone}
          />
        ))}
    </>
  );
}

type PlanSource = "live" | "stored";

interface ConfirmSlot {
  readonly holder: PlanSource | null;
  readonly take: (source: PlanSource) => (() => void) | null;
}

function OpenOnePlanMoveDialog(props: {
  readonly request: MoveDialogRequest;
  readonly onClose: () => void;
  readonly onPending: (
    hostId: string,
    rows: readonly EnvironmentMovePersonalProfile[],
  ) => void;
}): ReactNode {
  const { request, onClose, onPending } = props;
  const pick = useOnePlanMoveStore((state) => state.pick);
  const { hostName, hostVersion, currentTeamId } = useMoveHost(request.hostId);
  const client = useHostClientForHostId(request.hostId);
  const scope = useNamedHostScope(request.hostId);
  const destination = reviewedDestination(request);
  const direction =
    destination === null ? null : moveDirectionOf(request.from, destination);
  const availableMode = useOnePlanMoveMode(
    request.hostId,
    direction ?? "local_to_personal",
    scope.status,
  );

  // A disconnect during Confirm must not unmount the session that owns
  // the reply. Dismissal or a new opening still retires that session.
  const confirmSlot = useWriteSlot<PlanSource>();
  const mode = confirmSlot.holder ?? availableMode;

  // Older host moving Local -> Personal: hand off directly to legacy MoveSheet.
  const handoffLegacyMoveSheet =
    destination !== null &&
    direction === "local_to_personal" &&
    mode === "legacy";
  useEffect(() => {
    if (!handoffLegacyMoveSheet) return;
    onClose();
    useMoveSheetStore.getState().openSheet({
      hostId: request.hostId,
      hostName,
      purpose: request.purpose,
    });
  }, [
    handoffLegacyMoveSheet,
    hostName,
    onClose,
    request.hostId,
    request.purpose,
  ]);

  if (handoffLegacyMoveSheet) return null;

  // Older host moving Personal -> Local: render legacy StopSharingSession directly.
  if (
    destination !== null &&
    direction === "personal_to_local" &&
    mode === "legacy"
  ) {
    return (
      <StopSharingSession
        client={client}
        hostId={request.hostId}
        hostName={hostName}
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      />
    );
  }

  return (
    <OnePlanMoveDialogFrame onClose={onClose}>
      {destination === null || direction === null ? (
        <MoveDestinationPicker
          hostName={hostName}
          from={request.from}
          purpose={request.purpose}
          currentTeamId={currentTeamId}
          onSelect={(next) => pick(next)}
          onClose={onClose}
        />
      ) : (
        <OnePlanMoveRouteBody
          key={`${direction}:${destination.kind === "team" ? destination.teamId : destination.kind}`}
          request={request}
          hostName={hostName}
          hostVersion={hostVersion}
          currentTeamId={currentTeamId}
          client={client}
          scope={scope}
          destination={destination}
          direction={direction}
          mode={mode}
          confirmSlot={confirmSlot}
          onBack={request.to === null ? () => pick(null) : null}
          onClose={onClose}
          onPending={onPending}
        />
      )}
    </OnePlanMoveDialogFrame>
  );
}

function OnePlanMoveRouteBody(props: {
  readonly request: MoveDialogRequest;
  readonly hostName: string;
  readonly hostVersion: string;
  readonly currentTeamId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly scope: HostScope;
  readonly destination: MoveDestination;
  readonly direction: MoveDirection;
  readonly mode: OnePlanMoveMode;
  readonly confirmSlot: ConfirmSlot;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
  readonly onPending: (
    hostId: string,
    rows: readonly EnvironmentMovePersonalProfile[],
  ) => void;
}): ReactNode {
  const {
    request,
    hostName,
    hostVersion,
    currentTeamId,
    client,
    scope,
    destination,
    direction,
    mode,
    onBack,
    onClose,
    onPending,
  } = props;

  if (mode === "needs_update") {
    return (
      <NeedsUpdateView hostName={hostName} onBack={onBack} onClose={onClose} />
    );
  }
  if (mode === "unreachable") {
    return (
      <UnreachableRouteView
        hostId={request.hostId}
        hostName={hostName}
        scope={scope}
        onBack={onBack}
        onClose={onClose}
      />
    );
  }
  if (mode === "waiting") {
    return (
      <LoadingPlanView
        title={`Move ${hostName}`}
        intro={personalMoveIntro(destination.kind)}
        onBack={onBack}
        onClose={onClose}
      />
    );
  }

  return (
    <PlannedRouteSession
      request={request}
      hostName={hostName}
      hostVersion={hostVersion}
      currentTeamId={currentTeamId}
      client={client}
      destination={destination}
      direction={direction}
      source={mode === "stored" ? "stored" : "live"}
      confirmSlot={props.confirmSlot}
      onBack={onBack}
      onClose={onClose}
      onPending={onPending}
    />
  );
}

function leavePreviewErrorMessage(
  requiresPreview: boolean,
  isError: boolean,
  isFetching: boolean,
  error: HostRpcError | null,
): string | null {
  if (!requiresPreview || !isError || isFetching) return null;
  if (error !== null && computerNeedsConnection(error)) {
    return NEEDS_CONNECTION_MESSAGE.settings;
  }
  return LEAVE_PREVIEW_FAILED_MESSAGE;
}

function usePersonalLeaveForOnePlan(
  client: HostClient<HostRpcRegistry> | null,
  active: boolean,
) {
  const activeClient = active ? client : null;
  const offersLeave = usePersonalLeaveSupport(activeClient);
  const leavePreview = useHostQuery<
    HostRpcRegistry,
    "environment.move.stopPreview"
  >({
    cacheKeyIdentity: undefined,
    client: activeClient,
    method: "environment.move.stopPreview",
    params: { profileMode: "keep-personal" },
    preflight: () => {
      if (offersLeave) requirePersonalLeaveSupport(client);
    },
    requiredHostMethodVersion: () =>
      offersLeave
        ? {
            method: "environment.move.stopPreview",
            version: { major: 1, minor: 3 },
          }
        : null,
    options: {
      enabled: active && offersLeave && client !== null,
      refetchOnWindowFocus: false,
      staleTime: Number.POSITIVE_INFINITY,
    },
  });
  const requiresPreview = active && offersLeave;
  const previewReady =
    !requiresPreview ||
    (client !== null && leavePreview.isSuccess && !leavePreview.isFetching);
  const previewError = leavePreviewErrorMessage(
    requiresPreview,
    leavePreview.isError,
    leavePreview.isFetching,
    leavePreview.error,
  );
  const personalProfiles =
    requiresPreview && previewReady
      ? (leavePreview.data?.personalProfiles ?? null)
      : null;
  const leaveMetadata = usePersonalLeaveProviders(
    activeClient,
    personalProfiles !== null && personalProfiles.length > 0,
  );
  const leaveAccounts = usePersonalLeaveAccounts(activeClient);
  return {
    personalProfiles,
    leaveMetadata,
    leaveAccounts,
    previewReady,
    previewError,
    retryPreview: () => {
      void leavePreview.refetch();
    },
  };
}

function finishCompletedMove(input: {
  readonly act: number;
  readonly commitGeneration: number;
  readonly hostId: string;
  readonly hostName: string;
  readonly destination: MoveDestination;
  readonly targetEnvironmentId: string | null;
  readonly keepLocal: (hostId: string) => void;
  readonly onClose: () => void;
  /** False once this opening has closed or another dialog has replaced it. */
  readonly openingCurrent: boolean;
}): void {
  if (input.destination.kind === "local") input.keepLocal(input.hostId);
  if (!input.openingCurrent) return;
  input.onClose();
  followMovedComputer(input);
}

/** Keep display data only. Claims belong to the host even when its reply is lost. */
function stopNoteAfterMove(input: {
  readonly act: number;
  readonly hostId: string;
  readonly userId: string;
  readonly rows: readonly EnvironmentMovePersonalProfile[];
  readonly states: PersonalLeaveAccountStates;
}): () => void {
  const { act, hostId, userId, rows, states } = input;
  const signedInRows = rows.filter(
    (row) => states.get(personalLeaveAddress(row))?.kind === "signed-in",
  );
  const current = () =>
    signedInUserId(useAuthStore.getState()) === userId &&
    useSettingsEnvironmentPickStore.getState().moveActs.get(hostId) === act;
  return () => {
    if (!current()) return;
    useStopNotesStore.getState().add({
      hostId,
      lines: (results) =>
        current() ? unkeptSignInLines(results, signedInRows) : [],
    });
  };
}

function settlePersonalLeaveCompletion(input: {
  readonly hostId: string;
  readonly rows: readonly EnvironmentMovePersonalProfile[];
  readonly states: PersonalLeaveAccountStates;
  readonly profileResults: readonly EnvironmentMoveProfileResult[];
  readonly settle: (results: readonly EnvironmentMoveProfileResult[]) => void;
  readonly onPending: (
    hostId: string,
    rows: readonly EnvironmentMovePersonalProfile[],
  ) => void;
}): void {
  const pendingRows = input.rows.filter((row) => {
    const address = personalLeaveAddress(row);
    const result = input.profileResults.find(
      (item) => personalLeaveAddress(item) === address,
    );
    return (
      input.states.get(address)?.kind === "signed-in" &&
      result?.signIn === "installation-pending"
    );
  });
  input.onPending(input.hostId, pendingRows);
  input.settle(input.profileResults);
  for (const line of unkeptSignInLines(
    input.profileResults,
    input.rows.filter(
      (row) =>
        input.states.get(personalLeaveAddress(row))?.kind === "signed-in",
    ),
  ))
    toast(line);
}

interface PersonalLeaveAccountsHandle {
  readonly states: PersonalLeaveAccountStates;
  readonly change: (
    row: EnvironmentMovePersonalProfile,
    state: PersonalLeaveAccountState | null,
  ) => void;
  readonly releaseStale: (
    stale: readonly {
      readonly providerId: EnvironmentMovePersonalProfile["providerId"];
      readonly profileId: string;
      readonly admissionId: string;
    }[],
  ) => void;
  readonly settle: (results: readonly EnvironmentMoveProfileResult[]) => void;
}

interface ConfirmOutcomeInput {
  readonly act: number;
  readonly outcome: OnePlanMoveOutcome;
  readonly reading: OnePlanMoveReading;
  readonly hostId: string;
  readonly hostName: string;
  readonly destination: MoveDestination;
  readonly destinationName: string;
  readonly targetTeamEnvId: string | null;
  readonly dispatched: PendingMove | null;
  readonly isPersonalToLocal: boolean;
  readonly rows: readonly EnvironmentMovePersonalProfile[];
  readonly states: PersonalLeaveAccountStates;
  readonly leaveAccounts: PersonalLeaveAccountsHandle;
  readonly keepLocal: (hostId: string) => void;
  readonly setStaleNotice: (stale: boolean) => void;
  readonly onConfirmPlaced: (fence: PlacementReadFence | null) => void;
  readonly setConfirmError: (message: string | null) => void;
  readonly refetchPlan: () => void;
  readonly onClose: () => void;
  readonly onPending: (
    hostId: string,
    rows: readonly EnvironmentMovePersonalProfile[],
  ) => void;
  /** False once this opening has closed or another dialog has replaced it. */
  readonly openingCurrent: boolean;
  /**
   * False once the account that pressed Confirm is no longer the signed-in
   * one: its answer opens nothing and writes nothing for the next account.
   */
  readonly accountCurrent: boolean;
  /** The same account may still own this open review during verification. */
  readonly reviewOwned: boolean;
}

function retainUnresolvedDispatch(input: ConfirmOutcomeInput): void {
  const { outcome, dispatched } = input;
  if (dispatched === null) return;
  const unknownLost = outcome.kind === "lost" && !outcome.commitKnown;
  const unverifiedSettled =
    !input.accountCurrent &&
    (outcome.kind === "lost" || outcome.kind === "completed");
  if (!unknownLost && !unverifiedSettled) return;
  const picks = useSettingsEnvironmentPickStore.getState();
  picks.waitForMove({ ...dispatched, executing: false });
  if (input.openingCurrent && picks.moveActs.get(input.hostId) === input.act)
    input.onClose();
}

function handleLostOutcome(
  input: ConfirmOutcomeInput,
  outcome: Extract<OnePlanMoveOutcome, { readonly kind: "lost" }>,
): void {
  const targetEnvironmentId =
    input.reading.plan.targetEnvironmentId ?? input.targetTeamEnvId;
  const current =
    input.openingCurrent &&
    useSettingsEnvironmentPickStore.getState().acts === input.act;
  if (outcome.commitKnown) {
    input.dispatched?.onLocal?.();
    finishCompletedMove({
      ...input,
      targetEnvironmentId,
      commitGeneration: outcome.commitGeneration,
    });
  }
  if (!current) {
    if (outcome.commitKnown) {
      const progress = useMoveProgressDialogStore.getState();
      const target = progress.target;
      if (
        target?.hostId === input.hostId &&
        target.acceptanceId === outcome.acceptanceId &&
        target.commitKnown === false
      ) {
        useMoveProgressDialogStore.setState({
          target: {
            ...target,
            commitGeneration: outcome.commitGeneration,
            commitKnown: true,
          },
        });
        followMovedComputer({
          hostId: input.hostId,
          hostName: input.hostName,
          destination: input.destination,
          targetEnvironmentId,
          commitGeneration: outcome.commitGeneration,
          act: input.act,
        });
      }
    }
    return;
  }
  useMoveProgressDialogStore.getState().openDialog({
    hostId: input.hostId,
    hostName: input.hostName,
    acceptanceId: outcome.acceptanceId,
    commitGeneration: outcome.commitGeneration,
    destinationKind: input.destination.kind,
    targetEnvironmentId,
    planId: input.reading.plan.planId,
    movedCount: plannedMoveCount(input.reading.plan),
    commitKnown: outcome.commitKnown,
    destinationLabel: input.destinationName,
  });
}

function handleCompletedOutcome(
  input: ConfirmOutcomeInput,
  outcome: Extract<OnePlanMoveOutcome, { readonly kind: "completed" }>,
): void {
  if (input.isPersonalToLocal) {
    settlePersonalLeaveCompletion({
      hostId: input.hostId,
      rows: input.rows,
      states: input.states,
      profileResults: outcome.profileResults,
      settle: input.leaveAccounts.settle,
      onPending: input.onPending,
    });
  }
  const targetEnvironmentId =
    input.reading.plan.targetEnvironmentId ?? input.targetTeamEnvId;
  const commitGeneration = input.reading.plan.sharingGeneration + 1;
  finishCompletedMove({
    act: input.act,
    commitGeneration,
    hostId: input.hostId,
    hostName: input.hostName,
    destination: input.destination,
    targetEnvironmentId,
    keepLocal: input.keepLocal,
    onClose: input.onClose,
    openingCurrent: input.openingCurrent,
  });
  if (input.openingCurrent || input.dispatched === null) return;
  const progress = useMoveProgressDialogStore.getState();
  const target = progress.target;
  if (
    target?.hostId === input.hostId &&
    target.acceptanceId === input.dispatched.move.acceptanceId &&
    target.commitKnown === false
  ) {
    useMoveProgressDialogStore.setState({
      target: { ...target, verified: true },
    });
    followMovedComputer({
      hostId: input.hostId,
      hostName: input.hostName,
      destination: input.destination,
      targetEnvironmentId,
      commitGeneration,
      act: input.act,
    });
  }
}

function closeReopenedProgressDialog(
  hostId: string,
  dispatched: PendingMove | null,
): void {
  if (dispatched === null) return;
  const progress = useMoveProgressDialogStore.getState();
  const target = progress.target;
  if (
    target?.hostId === hostId &&
    target.acceptanceId === dispatched.move.acceptanceId &&
    target.commitKnown === false
  ) {
    progress.closeDialog();
  }
}

function handleConfirmOutcome(input: ConfirmOutcomeInput): void {
  // A temporary verification pause is not retirement. Keep the press's
  // account and let the watcher resume when that account is verified.
  // waitForMove rejects a replaced press, including across A → B → A.
  retainUnresolvedDispatch(input);
  const { outcome } = input;
  if (
    !input.accountCurrent &&
    !(input.reviewOwned && outcome.kind === "sign_ins_stale")
  )
    return;
  if (outcome.kind === "lost") {
    handleLostOutcome(input, outcome);
    return;
  }
  if (outcome.kind === "completed") {
    handleCompletedOutcome(input, outcome);
    return;
  }
  closeReopenedProgressDialog(input.hostId, input.dispatched);
  if (!input.openingCurrent) return;
  switch (outcome.kind) {
    case "stale":
      input.setStaleNotice(true);
      input.refetchPlan();
      return;
    case "placed":
      input.onConfirmPlaced(outcome.placementFence);
      return;
    case "sign_ins_stale":
      input.leaveAccounts.releaseStale(outcome.staleSignIns);
      input.setConfirmError(SIGN_INS_STALE_NOTICE);
      return;
    case "conflict":
      input.setConfirmError(SETTINGS_REFUSED_MESSAGE);
      return;
  }
}

/** The environment the computer named for this plan. The app's own record of it can lag behind. */
function reportedEnvironmentId(
  reading: OnePlanMoveReading,
  from: MoveDialogRequest["from"],
): string | null {
  const snapshot = reading.target.sourceSnapshot;
  return snapshot?.bindingKind === from ? snapshot.environmentId : null;
}

function usePlannedRouteEnvironments(
  currentTeamId: string | null,
  destination: MoveDestination,
  from: MoveDialogRequest["from"],
) {
  const envList = useEnvironmentListQuery(true);
  const environments = envList.data?.environments ?? [];
  const currentEnvironmentId =
    environments.find((env) =>
      from === "personal"
        ? env.kind === "personal"
        : env.kind === "team" && env.ownerId === currentTeamId,
    )?.environmentId ?? null;
  const targetTeamEnv =
    destination.kind === "team"
      ? (environments.find(
          (env) => env.kind === "team" && env.ownerId === destination.teamId,
        ) ?? null)
      : null;
  const targetTeamLabel = targetTeamEnv?.label ?? "Team";
  const reviewDestination = useMemo(
    (): MoveReviewDestination =>
      destination.kind === "team"
        ? { kind: "team", label: targetTeamLabel }
        : destination,
    [destination, targetTeamLabel],
  );
  // A reload and a negative verdict both need the exact source. A stale
  // Local snapshot alone cannot identify the Personal environment.
  const confirmationSource = (
    reading: OnePlanMoveReading,
    pending: boolean,
  ) => {
    const sourceEnvironmentId =
      from === "local"
        ? null
        : (reportedEnvironmentId(reading, from) ?? currentEnvironmentId);
    const missingPersonalSource =
      from === "personal" && sourceEnvironmentId === null;
    return {
      sourceEnvironmentId,
      missingPersonalSource,
      sourceUnavailable:
        missingPersonalSource &&
        !pending &&
        !envList.isPending &&
        !envList.isFetching,
    };
  };
  return {
    envList,
    confirmationSource,
    currentEnvironmentId,
    personalId:
      environments.find((env) => env.kind === "personal")?.environmentId ??
      null,
    targetTeamEnvId: targetTeamEnv?.environmentId ?? null,
    reviewDestination,
  };
}

interface AmbiguousPlacementCheck {
  readonly id: number;
  readonly fence: PlacementReadFence;
}

function placementFenceOf(
  ambiguousPlacement: AmbiguousPlacementCheck | null,
): PlacementReadFence | null {
  return ambiguousPlacement === null ? null : ambiguousPlacement.fence;
}

// The session is keyed by opening, computer, direction and destination. Keep
// picks through a refetch only for the same *unmasked* pair on the new plan.
function useKeptRows(reading: OnePlanMoveReading | undefined) {
  const [selection, setSelection] = useState<{
    reading: OnePlanMoveReading | undefined;
    ids: ReadonlySet<string>;
  }>({ reading, ids: new Set() });
  if (reading !== undefined && selection.reading !== reading) {
    const previous = selection.reading?.plan;
    const ids = new Set<string>();
    if (
      previous &&
      previous.targetEnvironmentId === reading.plan.targetEnvironmentId &&
      previous.targetTeamId === reading.plan.targetTeamId
    ) {
      const old = new Map(choosableRows(previous).map((row) => [row.id, row]));
      for (const row of choosableRows(reading.plan)) {
        const prior = old.get(row.id);
        if (
          selection.ids.has(row.id) &&
          prior &&
          prior.before === row.before &&
          prior.after === row.after
        )
          ids.add(row.id);
      }
    }
    setSelection({ reading, ids });
  }
  return {
    ids: selection.ids,
    change: (id: string, keep: boolean) => {
      setSelection((current) => {
        if (current.reading !== reading) return current;
        const ids = new Set(current.ids);
        if (keep) ids.add(id);
        else ids.delete(id);
        return { reading, ids };
      });
    },
  };
}

function useReviewGithubLogins(
  preview: OnePlanMoveReading | undefined,
  from: MoveDialogRequest["from"],
  currentEnvironmentId: string | null,
  personalId: string | null,
) {
  const enabled =
    preview !== undefined &&
    preview.plan.rows.some((row) => githubKeyInPlan(row) !== undefined);
  const sourceId =
    from === "local"
      ? personalId
      : ((preview && reportedEnvironmentId(preview, from)) ??
        currentEnvironmentId);
  return useMoveGithubLogins(
    enabled ? sourceId : null,
    enabled ? preview.plan.targetEnvironmentId : null,
  );
}

function PlannedRouteSession(props: {
  readonly request: MoveDialogRequest;
  readonly hostName: string;
  readonly hostVersion: string;
  readonly currentTeamId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly destination: MoveDestination;
  readonly direction: MoveDirection;
  readonly source: PlanSource;
  readonly confirmSlot: ConfirmSlot;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
  readonly onPending: (
    hostId: string,
    rows: readonly EnvironmentMovePersonalProfile[],
  ) => void;
}): ReactNode {
  const {
    request,
    hostName,
    hostVersion,
    currentTeamId,
    client,
    destination,
    direction,
    source,
    confirmSlot,
    onBack,
    onClose,
    onPending,
  } = props;
  const isThisHost = useReactiveLocalHostId() === request.hostId;
  const signedInAccount = useAuthStore(signedInUserId);
  const hasActiveMove = useSettingsEnvironmentPickStore((state) =>
    hasActiveMoveForHost(state, request.hostId, signedInAccount),
  );
  const keepLocal = useOnePlanMoveStore((state) => state.keepLocal);
  const noteComputerPlacement = useOnePlanMoveStore(
    (state) => state.noteComputerPlacement,
  );
  const placementAttempted =
    useOnePlanMoveStore((state) => state.placementReadOpening) ===
    request.opening;
  const relocated =
    useOnePlanMoveStore((state) => state.relocatedOpening) === request.opening;
  const {
    envList,
    confirmationSource,
    currentEnvironmentId,
    personalId,
    targetTeamEnvId,
    reviewDestination,
  } = usePlannedRouteEnvironments(currentTeamId, destination, request.from);

  const planQuery = useOnePlanMovePlanQuery({
    hostId: request.hostId,
    client,
    direction,
    targetTeamId: destination.kind === "team" ? destination.teamId : null,
    source,
    isThisHost,
    opening: request.opening,
    enabled: true,
  });
  const choices = useKeptRows(planQuery.data);
  const confirm = useOnePlanMoveConfirmMutation({
    hostId: request.hostId,
    hostVersion,
    client,
  });
  const isPersonalToLocal =
    direction === "personal_to_local" && source === "live";
  const leave = usePersonalLeaveForOnePlan(client, isPersonalToLocal);
  const [signingIn, setSigningIn] =
    useState<EnvironmentMovePersonalProfile | null>(null);
  const [staleNotice, setStaleNotice] = useState(relocated);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmPlaced, setConfirmPlaced] = useState(false);
  const [ambiguousPlacement, setAmbiguousPlacement] =
    useState<AmbiguousPlacementCheck | null>(null);
  const nextAmbiguousPlacementId = useRef(0);
  const consumedAmbiguousPlacementId = useRef<number | null>(null);
  const [stalePlanReads, setStalePlanReads] = useState(0);
  const planPlaced = planQuery.error instanceof OnePlanMovePlacedElsewhereError;
  const asking = shouldReadPlacement(
    planPlaced,
    confirmPlaced,
    placementAttempted,
    ambiguousPlacement !== null,
  );
  const placement = useComputerPlacement(
    request.hostId,
    asking,
    placementFenceOf(ambiguousPlacement),
  );
  const placementNoted = useRef(false);
  const sameSideReload = useRef(false);
  const staleReread = useRef(false);
  const openingLife = useRef(0);
  useLayoutEffect(() => {
    return () => {
      openingLife.current += 1;
    };
  }, [request.hostId, request.opening]);

  useEffect(() => {
    if (!asking || placement.kind === "pending") return;
    const isAmbiguous = ambiguousPlacement !== null;
    if (isAmbiguous) {
      if (consumedAmbiguousPlacementId.current === ambiguousPlacement.id) {
        return;
      }
      consumedAmbiguousPlacementId.current = ambiguousPlacement.id;
      setAmbiguousPlacement(null);
    } else {
      if (placementNoted.current) return;
      placementNoted.current = true;
    }
    const giveUp = (): void => {
      if (!isAmbiguous) {
        noteComputerPlacement({
          from: request.from,
          clearFixedDestination: false,
          environmentChanged: false,
        });
      }
      if (confirmPlaced || isAmbiguous) {
        setConfirmError(SETTINGS_REFUSED_MESSAGE);
      }
    };
    if (placement.kind === "unknown") {
      giveUp();
      return;
    }
    const decision = placementAfterRefusal({
      placement,
      startedOn: {
        side: request.from,
        environmentId: placedReviewEnvironmentId(
          planQuery.error,
          planQuery.data?.target.sourceSnapshot?.environmentId ?? null,
        ),
      },
      destination,
    });
    if (decision === "refuse") {
      giveUp();
      return;
    }
    const sameSide = placement.side === request.from;
    noteComputerPlacement({
      from: placement.side,
      clearFixedDestination: decision === "picker",
      environmentChanged: decision === "reload" && sameSide,
    });
    if (decision !== "reload" || !sameSide) return;
    if (sameSideReload.current) return;
    sameSideReload.current = true;
    setStaleNotice(true);
    void planQuery.refetch();
  }, [
    ambiguousPlacement,
    asking,
    confirmPlaced,
    destination,
    noteComputerPlacement,
    placement,
    planQuery,
    request.from,
  ]);

  useEffect(() => {
    if (!(planQuery.error instanceof OnePlanMovePlanStaleError)) return;
    if (staleReread.current) return;
    staleReread.current = true;
    setStalePlanReads(1);
    setStaleNotice(true);
    void planQuery.refetch();
  }, [planQuery]);

  const githubLogins = useReviewGithubLogins(
    planQuery.data,
    request.from,
    currentEnvironmentId,
    personalId,
  );
  const reviewed = useMemo(() => {
    // A failed refetch retains the rejected plan in data. Only a settled
    // successful read can supply the review and its Confirm handler.
    if (!planQuery.isSuccess || planQuery.fetchStatus !== "idle") return null;
    const sourceEnvironmentId =
      reportedEnvironmentId(planQuery.data, request.from) ??
      currentEnvironmentId;
    return {
      reading: planQuery.data,
      review: buildMoveReview({
        plan: planQuery.data.plan,
        githubLogins,
        snapshot: planQuery.data.target.sourceSnapshot,
        keptRowIds: choices.ids,
        hostName,
        // A Local computer uses its owner's Personal skills.
        sourceLabel:
          request.from === "team"
            ? (envList.data?.environments.find(
                (env) => env.environmentId === sourceEnvironmentId,
              )?.label ?? "the team")
            : "Personal",
        destination: reviewDestination,
      }),
    };
  }, [
    choices.ids,
    githubLogins,
    currentEnvironmentId,
    envList.data,
    hostName,
    planQuery.data,
    planQuery.fetchStatus,
    planQuery.isSuccess,
    request.from,
    reviewDestination,
  ]);

  const dn = destinationLabel(reviewDestination);
  if (reviewed === null) {
    return renderUnreadPlan({
      title: `Move ${hostName} to ${dn}`,
      intro: personalMoveIntro(reviewDestination.kind),
      pending: planQuery.isPending,
      fetching: planQuery.fetchStatus !== "idle",
      error: planQuery.error,
      asking,
      stalePlanReads,
      onRetry: () => {
        redialHostForRetry(request.hostId);
        void planQuery.refetch();
      },
      onBack,
      onClose,
    });
  }

  const { reading, review } = reviewed;
  const providers = leave.leaveMetadata.list?.providers ?? [];
  const confirmPending = confirmSlot.holder !== null;
  const { sourceEnvironmentId, missingPersonalSource, sourceUnavailable } =
    confirmationSource(reading, confirmPending);
  if (sourceUnavailable) {
    return (
      <PlanErrorView
        title={`Move ${hostName} to ${dn}`}
        message={planFailureMessage(envList.error)}
        onRetry={() => void envList.refetch()}
        onBack={onBack}
        onClose={onClose}
      />
    );
  }
  const handleConfirm = (): void => {
    const pressedBy = signedInUserId(useAuthStore.getState());
    if (
      pressedBy === null ||
      pressedBy !== signedInAccount ||
      missingPersonalSource ||
      !leave.previewReady ||
      asking
    )
      return;
    const release = confirmSlot.take(source);
    if (release === null) return;
    const life = openingLife.current;
    const act = useSettingsEnvironmentPickStore
      .getState()
      .tryStartMove(request.hostId, pressedBy);
    if (act === null) {
      release();
      return;
    }
    setConfirmError(null);
    const rows = leave.personalProfiles ?? [];
    const states = leave.leaveAccounts.states;
    const profileMode =
      direction === "personal_to_local" ? "keep-personal" : null;
    const profileSignIns = isPersonalToLocal
      ? personalLeaveSignIns(rows, states)
      : [];
    const returnClaims = leave.leaveAccounts.takeSubmitted(profileSignIns);
    const ownsPress = () =>
      useSettingsEnvironmentPickStore
        .getState()
        .moveActs.get(request.hostId) === act;
    const pressCurrent = () =>
      ownsPress() && signedInUserId(useAuthStore.getState()) === pressedBy;
    // Verification can pause while this account still owns the review
    // and its unexpired sign-in claims. It cannot dispatch another write.
    const ownsReview = () =>
      openingLife.current === life &&
      ownsPress() &&
      useAuthStore.getState().contextMetadata?.userId === pressedBy;
    let dispatched: PendingMove | null = null;
    const onDispatch = (acceptanceId: string): boolean => {
      if (!pressCurrent()) return false;
      const targetEnvironmentId =
        reading.plan.targetEnvironmentId ?? targetTeamEnvId;
      const commitGeneration = reading.plan.sharingGeneration + 1;
      dispatched = {
        userId: pressedBy,
        act,
        executing: true,
        progressTarget: {
          hostId: request.hostId,
          hostName,
          acceptanceId,
          commitGeneration,
          destinationKind: destination.kind,
          targetEnvironmentId,
          planId: reading.plan.planId,
          movedCount: plannedMoveCount(reading.plan),
          commitKnown: false,
          destinationLabel: dn,
        },
        onLocal: isPersonalToLocal
          ? stopNoteAfterMove({
              act,
              hostId: request.hostId,
              userId: pressedBy,
              rows,
              states,
            })
          : undefined,
        move: {
          acceptanceId,
          direction,
          sourceEnvironmentId,
          hostId: request.hostId,
          hostName,
          commitGeneration,
          destinationKind: destination.kind,
          targetEnvironmentId,
        },
      };
      useSettingsEnvironmentPickStore.getState().waitForMove(dispatched);
      return pressCurrent();
    };
    void confirm
      .mutateAsync({
        reading,
        keptRowIds: [...choices.ids],
        sourceEnvironmentId,
        profileMode,
        profileSignIns,
        isCurrent: pressCurrent,
        onDispatch,
      })
      .then((outcome) => {
        const current = pressCurrent();
        const owned = ownsReview();
        if (outcome.kind === "completed") {
          // The host's results, never dismissal, decide which it used.
          returnClaims(true);
          if (!current) leave.leaveAccounts.settle(outcome.profileResults);
        } else if (outcome.kind !== "lost") {
          returnClaims(owned);
        }
        handleConfirmOutcome({
          act,
          outcome,
          reading,
          hostId: request.hostId,
          hostName,
          destination,
          destinationName: dn,
          targetTeamEnvId,
          dispatched,
          isPersonalToLocal,
          rows,
          states,
          leaveAccounts: leave.leaveAccounts,
          keepLocal,
          setStaleNotice,
          onConfirmPlaced: (fence) => {
            if (fence !== null) {
              nextAmbiguousPlacementId.current += 1;
              setAmbiguousPlacement({
                id: nextAmbiguousPlacementId.current,
                fence,
              });
              return;
            }
            if (placementAttempted) {
              setConfirmError(SETTINGS_REFUSED_MESSAGE);
              return;
            }
            setConfirmPlaced(true);
          },
          setConfirmError,
          refetchPlan: () => {
            void planQuery.refetch();
          },
          onClose,
          onPending,
          openingCurrent: openingLife.current === life,
          accountCurrent: current,
          reviewOwned: owned,
        });
      })
      .catch((error: unknown) => {
        const current = pressCurrent();
        const open = current && openingLife.current === life;
        returnClaims(ownsReview());
        if (current) closeReopenedProgressDialog(request.hostId, dispatched);
        if (open && error instanceof Error) setConfirmError(error.message);
      })
      .finally(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        if (dispatched !== null) picks.forgetMove(dispatched);
        picks.finishMoveAttempt(request.hostId, act);
        release();
      });
  };

  return (
    <>
      <OnePlanMoveReviewView
        review={
          request.purpose ? { ...review, subtitle: request.purpose } : review
        }
        choices={choices}
        staleNotice={staleNotice}
        confirmPending={confirmPending}
        confirmDisabled={
          signedInAccount === null ||
          missingPersonalSource ||
          !leave.previewReady ||
          asking ||
          hasActiveMove
        }
        confirmError={confirmError}
        footerWarning={isIntoTeam(direction) ? <TeamTransferWarning /> : null}
        extraContent={
          <RouteExtraContent
            hostId={request.hostId}
            direction={direction}
            currentEnvironmentId={currentEnvironmentId ?? targetTeamEnvId}
            personalProfiles={leave.personalProfiles}
            previewError={leave.previewError}
            onRetryPreview={leave.retryPreview}
            providers={providers}
            states={leave.leaveAccounts.states}
            pending={confirmPending}
            onSignIn={setSigningIn}
            onChange={leave.leaveAccounts.change}
          />
        }
        onBack={onBack}
        onClose={onClose}
        onConfirm={handleConfirm}
      />
      {signingIn !== null && leave.personalProfiles !== null ? (
        <PersonalLeaveSignIn
          row={signingIn}
          client={client}
          hostId={request.hostId}
          providers={providers}
          metadataQuery={leave.leaveMetadata.query}
          onSettled={(state) => leave.leaveAccounts.change(signingIn, state)}
          onClose={() => setSigningIn(null)}
        />
      ) : null}
    </>
  );
}

/** Every move into a team gives the team the computer. */
function isIntoTeam(direction: MoveDirection): boolean {
  return (
    direction === "local_to_team" ||
    direction === "personal_to_team" ||
    direction === "team_to_team"
  );
}

function RouteExtraContent(props: {
  readonly hostId: string;
  readonly direction: MoveDirection;
  /**
   * The environment the running-work count is asked under: the one the computer
   * leaves, else the team it goes to (a Local computer has none; the host
   * counts the asker's work on the computer whichever environment names it).
   */
  readonly currentEnvironmentId: string | null;
  readonly personalProfiles: readonly EnvironmentMovePersonalProfile[] | null;
  readonly previewError: string | null;
  readonly onRetryPreview: () => void;
  readonly providers: ProvidersListResponse["providers"];
  readonly states: PersonalLeaveAccountStates;
  readonly pending: boolean;
  readonly onSignIn: (row: EnvironmentMovePersonalProfile) => void;
  readonly onChange: (
    row: EnvironmentMovePersonalProfile,
    state: PersonalLeaveAccountState | null,
  ) => void;
}): ReactNode {
  const { personalProfiles } = props;
  return (
    <>
      {isIntoTeam(props.direction) ? (
        <p className="text-ui-xs text-muted-foreground">{GIVE_RESTARTS}</p>
      ) : null}
      {props.direction === "team_to_local" || isIntoTeam(props.direction) ? (
        <ClaimRunningWork
          hostId={props.hostId}
          environmentId={props.currentEnvironmentId}
        />
      ) : null}
      {props.previewError !== null ? (
        <div
          role="alert"
          data-testid="one-plan-move-preview-error"
          className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-ui-xs text-destructive"
        >
          <span>{props.previewError}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={props.pending}
            onClick={props.onRetryPreview}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {personalProfiles !== null && personalProfiles.length > 0 ? (
        <div className="rounded-xl border border-border/60 bg-foreground/3 p-3.5">
          <PersonalLeaveAccounts
            rows={personalProfiles}
            providers={props.providers}
            states={props.states}
            pending={props.pending}
            guidance={
              personalProfiles.some((row) => row.signIn === "offered") ? (
                <p className="mb-2 text-ui-xs text-muted-foreground">
                  {PERSONAL_LEAVE_GUIDANCE}
                </p>
              ) : null
            }
            onSignIn={props.onSignIn}
            onChange={props.onChange}
          />
        </div>
      ) : null}
    </>
  );
}

function shouldReadPlacement(
  planPlaced: boolean,
  confirmPlaced: boolean,
  placementAttempted: boolean,
  hasAmbiguousPlacement: boolean,
): boolean {
  return (
    hasAmbiguousPlacement ||
    ((planPlaced || confirmPlaced) && !placementAttempted)
  );
}

function renderUnreadPlan(input: {
  readonly title: string;
  readonly intro: readonly string[];
  readonly pending: boolean;
  readonly fetching: boolean;
  readonly error: Error | null;
  readonly asking: boolean;
  readonly stalePlanReads: number;
  readonly onRetry: () => void;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  if (
    input.pending ||
    input.fetching ||
    (input.asking && input.error instanceof OnePlanMovePlacedElsewhereError) ||
    (input.error instanceof OnePlanMovePlanStaleError &&
      input.stalePlanReads === 0)
  ) {
    return (
      <LoadingPlanView
        title={input.title}
        intro={input.intro}
        onBack={input.onBack}
        onClose={input.onClose}
      />
    );
  }
  return (
    <PlanErrorView
      title={input.title}
      message={planFailureMessage(input.error)}
      onRetry={input.onRetry}
      onBack={input.onBack}
      onClose={input.onClose}
    />
  );
}

function useEnvironmentListQueryHash(viewerId: string): string {
  const queryClient = useQueryClient();
  const teams = useAuthStore((state) => state.shareableTeams);
  const teamsRead = useMemo(
    () =>
      [...teams]
        .sort((a, b) => compareAscending(a.teamId, b.teamId))
        .map((team) => [team.teamId, team.slug]),
    [teams],
  );
  return useMemo(
    () =>
      queryClient.defaultQueryOptions({
        queryKey: [
          ...hostQueryKeys.method<HostRpcRegistry, "environment.list">(
            ENVIRONMENT_CLOUD_QUERY_SCOPE,
            "environment.list",
            EMPTY_ENV_LIST_PARAMS,
          ),
          viewerId,
          teamsRead,
        ],
      }).queryHash,
    [queryClient, viewerId, teamsRead],
  );
}

function readFencedHostLists(input: {
  readonly cache: QueryCache;
  readonly ids: readonly string[];
  readonly hostListHashes: readonly string[];
  readonly placementFence: PlacementReadFence;
  readonly lists: EnvironmentHostLists;
}): {
  readonly hostsByEnvironmentId: ReadonlyMap<
    string,
    readonly { readonly hostId: string }[]
  >;
  readonly failedEnvironmentIds: ReadonlySet<string>;
} {
  const hostsByEnvironmentId = new Map<
    string,
    readonly { readonly hostId: string }[]
  >();
  const failedEnvironmentIds = new Set<string>();
  for (let index = 0; index < input.ids.length; index += 1) {
    const id = input.ids[index];
    const hash = input.hostListHashes[index];
    const entry = input.cache.get(hash);
    if (entry === undefined || entry.state.fetchStatus === "fetching") {
      continue;
    }
    if (entry.state.fetchStatus === "paused") {
      failedEnvironmentIds.add(id);
      continue;
    }
    const baseline = input.placementFence.get(hash) ?? ZERO_PLACEMENT_BASELINE;
    if (
      entry.state.status === "error" &&
      entry.state.errorUpdateCount > baseline.errorCount
    ) {
      failedEnvironmentIds.add(id);
      continue;
    }
    if (
      entry.state.status === "success" &&
      entry.state.dataUpdateCount > baseline.dataCount
    ) {
      const hosts = input.lists.hostsByEnvironmentId.get(id);
      if (hosts !== undefined) hostsByEnvironmentId.set(id, hosts);
    }
  }
  return { hostsByEnvironmentId, failedEnvironmentIds };
}

function cacheEntrySignature(cache: QueryCache, hash: string): string {
  const entry = cache.get(hash);
  if (entry === undefined) return "none";
  return `${entry.state.status}:${entry.state.fetchStatus}:${String(entry.state.dataUpdateCount)}:${String(entry.state.errorUpdateCount)}`;
}

function useFencedEnvironmentList(
  enabled: boolean,
  placementFence: PlacementReadFence | null,
  viewerId: string,
): {
  readonly listAnswered: boolean;
  readonly listFailed: boolean;
  readonly environments: readonly EnvironmentDescriptorV11[];
} {
  const envListHash = useEnvironmentListQueryHash(viewerId);
  const envList = useEnvironmentListQuery(enabled);
  const catalogState = useFencedCatalog(
    enabled,
    placementFence,
    envListHash,
    envList,
  );
  const listAnswered = catalogState === "answered";
  const listFailed = catalogState === "failed";
  const environments = useMemo(
    () => (listAnswered ? (envList.data?.environments ?? []) : []),
    [listAnswered, envList.data?.environments],
  );
  return { listAnswered, listFailed, environments };
}

function useComputerPlacement(
  hostId: string,
  enabled: boolean,
  placementFence: PlacementReadFence | null,
): ComputerPlacement {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  const viewerId = useCloudChatViewerId();
  const { listAnswered, listFailed, environments } = useFencedEnvironmentList(
    enabled,
    placementFence,
    viewerId,
  );
  const ids = useMemo(
    () => environments.map((env) => env.environmentId),
    [environments],
  );
  const lists = useEnvironmentHostLists(ids, enabled && listAnswered, "listed");
  const hostListHashes = useMemo(
    () =>
      ids.map(
        (environmentId) =>
          queryClient.defaultQueryOptions({
            queryKey: environmentCloudQuery(
              "environment.host.list",
              { environmentId },
              viewerId,
              hostListKeyIdentity("listed"),
            ).queryKey,
          }).queryHash,
      ),
    [ids, queryClient, viewerId],
  );
  const subscribe = useCallback(
    (onChange: () => void) =>
      cache.subscribe(notifyManager.batchCalls(onChange)),
    [cache],
  );
  const getCacheSignature = useCallback((): string => {
    if (!enabled || placementFence === null || !listAnswered) return "";
    return hostListHashes
      .map((hash) => cacheEntrySignature(cache, hash))
      .join("|");
  }, [cache, enabled, hostListHashes, listAnswered, placementFence]);
  useSyncExternalStore(subscribe, getCacheSignature);

  useEffect(() => {
    if (!enabled || placementFence === null || !listAnswered) return;
    for (const hash of hostListHashes) {
      const entry = cache.get(hash);
      if (entry === undefined || entry.state.fetchStatus !== "idle") continue;
      const baseline = placementFence.get(hash) ?? ZERO_PLACEMENT_BASELINE;
      if (
        entry.state.dataUpdateCount <= baseline.dataCount &&
        entry.state.errorUpdateCount <= baseline.errorCount
      ) {
        void queryClient.invalidateQueries({
          predicate: (query) => query.queryHash === hash,
        });
      }
    }
  }, [
    cache,
    enabled,
    hostListHashes,
    listAnswered,
    placementFence,
    queryClient,
  ]);

  const resolvedLists =
    placementFence === null
      ? lists
      : readFencedHostLists({
          cache,
          ids,
          hostListHashes,
          placementFence,
          lists,
        });
  return computerPlacement({
    hostId,
    environmentsAnswered: listAnswered,
    environmentsFailed: listFailed,
    environments,
    hostsByEnvironmentId: resolvedLists.hostsByEnvironmentId,
    failedEnvironmentIds: resolvedLists.failedEnvironmentIds,
  });
}

function placedReviewEnvironmentId(
  error: unknown,
  snapshotEnvironmentId: string | null,
): string | null {
  if (error instanceof OnePlanMovePlacedElsewhereError) {
    return error.sourceEnvironmentId;
  }
  return snapshotEnvironmentId;
}

function planFailureMessage(error: Error | null): string {
  if (error instanceof OnePlanMovePlanStaleError) {
    return SETTINGS_REFUSED_MESSAGE;
  }
  return error?.message ?? "Could not read what this move changes.";
}

function LoadingPlanView(props: {
  readonly title: string;
  readonly intro: readonly string[];
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription>Reading what this move changes…</DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
        data-testid="one-plan-move-loading"
      >
        <MoveIntro lines={props.intro} />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onBack ?? props.onClose}
        >
          {props.onBack !== null ? "Back" : "Not now"}
        </Button>
      </DialogFooter>
    </>
  );
}

function PlanErrorView(props: {
  readonly title: string;
  readonly message: string;
  readonly onRetry: () => void;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription className="sr-only">
          Could not load the move plan.
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
          data-testid="one-plan-move-plan-error"
        >
          {props.message}
        </p>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onBack ?? props.onClose}
        >
          {props.onBack !== null ? "Back" : "Not now"}
        </Button>
        <Button type="button" size="sm" onClick={props.onRetry}>
          Try again
        </Button>
      </DialogFooter>
    </>
  );
}

function NeedsUpdateView(props: {
  readonly hostName: string;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Update ${props.hostName} to move`}</DialogTitle>
        <DialogDescription className="sr-only">
          This computer needs an update before moving.
        </DialogDescription>
      </DialogHeader>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
        data-testid="one-plan-move-needs-update"
      >
        <p className="text-ui-sm text-muted-foreground">
          {needsUpdateSubtitle(props.hostName)}
        </p>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onBack ?? props.onClose}
        >
          {props.onBack !== null ? "Back" : "Close"}
        </Button>
      </DialogFooter>
    </>
  );
}

function UnreachableRouteView(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly scope: HostScope;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  const { scope } = props;
  const title =
    scope.status === "vanished"
      ? vanishedNoticeTitle(scope.hostLabel)
      : unreachableNoticeTitle(scope.host ?? { name: props.hostName });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">
          This computer must be online for this move.
        </DialogDescription>
      </DialogHeader>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
        data-testid="one-plan-move-unreachable"
      >
        {scope.status !== "vanished" && scope.host !== null ? (
          <UnreachableNotice
            scope={scope}
            host={scope.host}
            retry={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => redialHostForRetry(props.hostId)}
              >
                Try again
              </Button>
            }
          />
        ) : (
          <HostScopeGate scope={scope} skeleton={null}>
            {null}
          </HostScopeGate>
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onBack ?? props.onClose}
        >
          {props.onBack !== null ? "Back" : "Close"}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Follows a Personal -> Local sign-in install left pending after Confirm.
 * Mounted at the dialog root so it outlives closing the dialog.
 */
function PendingOnePlanLeaveSignIn(props: {
  readonly userId: string;
  readonly hostId: string;
  readonly row: EnvironmentMovePersonalProfile;
  readonly onDone: (hostId: string, address: string) => void;
}): ReactNode {
  const { userId, hostId, row, onDone } = props;
  const client = useHostClientForHostId(hostId);
  const wait = useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => hostId,
  }).mutateAsync;
  useLayoutEffect(() => {
    const abort = new AbortController();
    const cancelled = (): boolean =>
      abort.signal.aborted ||
      signedInUserId(useAuthStore.getState()) !== userId;
    if (cancelled()) return;
    let finished = false;
    const address = personalLeaveAddress(row);
    const id = toast(`${row.label}: ${PERSON_NOTICE_TEXT.waiting}`, {
      duration: Infinity,
    });
    const follow = async (): Promise<void> => {
      let count: number | null = null;
      let target = row.profileId;
      try {
        while (!cancelled()) {
          const answer = await wait({
            request: {
              providerId: row.providerId,
              profileId: target,
              lastSeenReaderCount: count,
            },
            signal: abort.signal,
            readsProfileOutcome: false,
          });
          if (cancelled()) return;
          if (
            answer.installation !== null &&
            answer.installation !== undefined
          ) {
            count = answer.installation.count;
            target = answer.installation.admissionId;
            continue;
          }
          const profile = answer.state?.profiles.find(
            (item) => item.profileId === row.profileId,
          );
          if (profile !== undefined)
            toast(
              `${row.label}: ${profileAuthStatusText(providerProfileSchema.parse(profile))}`,
              { id, duration: 4000 },
            );
          else toast.dismiss(id);
          finished = true;
          onDone(hostId, address);
          return;
        }
      } catch {
        if (!cancelled()) {
          toast.dismiss(id);
          onDone(hostId, address);
        }
      }
    };
    void follow();
    return () => {
      abort.abort();
      if (!finished) toast.dismiss(id);
    };
  }, [hostId, onDone, row, userId, wait]);
  return null;
}

function unkeptSignInLines(
  results: readonly EnvironmentMoveProfileResult[],
  rows: readonly EnvironmentMovePersonalProfile[],
): readonly string[] {
  const byAddress = new Map(
    rows.map((row) => [personalLeaveAddress(row), row]),
  );
  const lines: string[] = [];
  for (const result of results) {
    if (
      result.signIn !== "sign-in-unavailable" &&
      result.signIn !== "installation-failed" &&
      result.signIn !== "skipped"
    )
      continue;
    const address = personalLeaveAddress(result);
    const row = byAddress.get(address);
    if (row !== undefined)
      lines.push(
        personalLeaveSignInNotKept(
          row.label,
          providerDisplayName(row.providerId),
          row.shared,
        ),
      );
  }
  return lines;
}
