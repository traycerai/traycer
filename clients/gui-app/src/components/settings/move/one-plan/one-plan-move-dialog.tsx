import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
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
  destinationLabel,
  plannedMoveCount,
  type MoveReview,
  type MoveReviewDestination,
} from "@/components/settings/move/one-plan/move-review-model";
import { OnePlanMoveReviewView } from "@/components/settings/move/one-plan/one-plan-move-review";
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
import { GIVE_RESTARTS_ONCE } from "@/components/settings/panels/team-give-copy";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  moveDirectionOf,
  useMoveHost,
  useOnePlanMoveConfirmMutation,
  useOnePlanMoveMode,
  useOnePlanMovePlanQuery,
  type OnePlanMoveMode,
  type OnePlanMoveOutcome,
  type OnePlanMoveReading,
} from "@/hooks/environment/use-one-plan-move";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useProvidersAwaitLoginForClient } from "@/hooks/providers/use-providers-await-login-mutation";
import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { providerDisplayName } from "@/lib/provider-ordering";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  reviewedDestination,
  useOnePlanMoveStore,
  type MoveDestination,
  type MoveDialogRequest,
} from "@/stores/settings/one-plan-move-store";
import { useStopNotesStore } from "@/stores/settings/stop-notes-store";

interface PendingProfileEntry {
  readonly hostId: string;
  readonly row: EnvironmentMovePersonalProfile;
}

const SIGN_INS_STALE_NOTICE =
  "A sign-in expired before the move ran. Sign in again or skip it to continue.";

/**
 * The unified one-plan move dialog ("Move to Personal…" / "Move to…"),
 * mounted once app-wide in `EnvironmentSheetsHost`. Every route renders the
 * rows authn's `move-plan` returned and confirms only that plan's id and hash.
 */
export function OnePlanMoveDialog(): ReactNode {
  const request = useOnePlanMoveStore((state) => state.request);
  const close = useOnePlanMoveStore((state) => state.close);
  const [pendingProfiles, setPendingProfiles] = useState<
    readonly PendingProfileEntry[]
  >([]);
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
      if (rows.length === 0) return;
      setPendingProfiles((current) => [
        ...current,
        ...rows.map((row) => ({ hostId, row })),
      ]);
    },
    [],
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
      {pendingProfiles.map((entry) => (
        <PendingOnePlanLeaveSignIn
          key={`${entry.hostId}:${personalLeaveAddress(entry.row)}`}
          hostId={entry.hostId}
          row={entry.row}
          onDone={onPendingDone}
        />
      ))}
    </>
  );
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
  const mode = useOnePlanMoveMode(
    request.hostId,
    direction ?? "local_to_personal",
    scope.status,
  );

  // Older host moving Local -> Personal: hand off directly to legacy MoveSheet.
  const handoffLegacyMoveSheet =
    destination !== null &&
    direction === "local_to_personal" &&
    mode === "legacy";
  useEffect(() => {
    if (!handoffLegacyMoveSheet) return;
    onClose();
    useMoveSheetStore
      .getState()
      .openSheet({ hostId: request.hostId, hostName });
  }, [handoffLegacyMoveSheet, hostName, onClose, request.hostId]);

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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,42rem)] flex-col overflow-hidden sm:max-w-none"
        data-testid="one-plan-move-dialog"
      >
        {destination === null || direction === null ? (
          <MoveDestinationPicker
            hostName={hostName}
            from={request.from}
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
            onBack={request.to === null ? () => pick(null) : null}
            onClose={onClose}
            onPending={onPending}
          />
        )}
      </DialogContent>
    </Dialog>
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
      onBack={onBack}
      onClose={onClose}
      onPending={onPending}
    />
  );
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
  const personalProfiles =
    active && offersLeave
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
    previewPending: active && offersLeave && leavePreview.isPending,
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
  readonly setConfirmPlaced: (placed: boolean) => void;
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
  if (!current) return;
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
  finishCompletedMove({
    act: input.act,
    commitGeneration: input.reading.plan.sharingGeneration + 1,
    hostId: input.hostId,
    hostName: input.hostName,
    destination: input.destination,
    targetEnvironmentId:
      input.reading.plan.targetEnvironmentId ?? input.targetTeamEnvId,
    keepLocal: input.keepLocal,
    onClose: input.onClose,
    openingCurrent: input.openingCurrent,
  });
}

function handleConfirmOutcome(input: ConfirmOutcomeInput): void {
  // A temporary verification pause is not retirement. Keep the press's
  // account and let the watcher resume when that account is verified.
  // waitForMove rejects a replaced press, including across A → B → A.
  retainUnresolvedDispatch(input);
  if (!input.accountCurrent) return;
  const { outcome } = input;
  if (outcome.kind === "lost") {
    handleLostOutcome(input, outcome);
    return;
  }
  if (outcome.kind === "completed") {
    handleCompletedOutcome(input, outcome);
    return;
  }
  if (!input.openingCurrent) return;
  switch (outcome.kind) {
    case "stale":
      input.setStaleNotice(true);
      input.refetchPlan();
      return;
    case "placed":
      input.setConfirmPlaced(true);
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

/** The environment a Personal computer runs now, for a move that leaves it. */
function personalSourceEnvironmentId(
  direction: MoveDirection,
  environments: readonly EnvironmentDescriptorV11[],
): string | null {
  if (direction !== "personal_to_team" && direction !== "personal_to_local")
    return null;
  return (
    environments.find((env) => env.kind === "personal")?.environmentId ?? null
  );
}

function usePlannedRouteEnvironments(
  currentTeamId: string | null,
  destination: MoveDestination,
  direction: MoveDirection,
): {
  readonly currentEnvironmentId: string | null;
  readonly targetTeamEnvId: string | null;
  readonly reviewDestination: MoveReviewDestination;
} {
  const envList = useEnvironmentListQuery(true);
  const environments = envList.data?.environments ?? [];
  const currentEnvironmentId =
    currentTeamId === null
      ? personalSourceEnvironmentId(direction, environments)
      : (environments.find(
          (env) => env.kind === "team" && env.ownerId === currentTeamId,
        )?.environmentId ?? null);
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
  return {
    currentEnvironmentId,
    targetTeamEnvId: targetTeamEnv?.environmentId ?? null,
    reviewDestination,
  };
}

function PlannedRouteSession(props: {
  readonly request: MoveDialogRequest;
  readonly hostName: string;
  readonly hostVersion: string;
  readonly currentTeamId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly destination: MoveDestination;
  readonly direction: MoveDirection;
  readonly source: "live" | "stored";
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
    onBack,
    onClose,
    onPending,
  } = props;
  const isThisHost = useReactiveLocalHostId() === request.hostId;
  const keepLocal = useOnePlanMoveStore((state) => state.keepLocal);
  const noteComputerPlacement = useOnePlanMoveStore(
    (state) => state.noteComputerPlacement,
  );
  const placementAttempted =
    useOnePlanMoveStore((state) => state.placementReadOpening) ===
    request.opening;
  const relocated =
    useOnePlanMoveStore((state) => state.relocatedOpening) === request.opening;
  const { currentEnvironmentId, targetTeamEnvId, reviewDestination } =
    usePlannedRouteEnvironments(currentTeamId, destination, direction);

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
  const [stalePlanReads, setStalePlanReads] = useState(0);
  const [reloadingPlacement, setReloadingPlacement] = useState(false);
  const planPlaced = planQuery.error instanceof OnePlanMovePlacedElsewhereError;
  const asking = shouldReadPlacement(
    planPlaced,
    confirmPlaced,
    placementAttempted,
  );
  const placement = useComputerPlacement(request.hostId, asking);
  const placementNoted = useRef(false);
  const sameSideReload = useRef(false);
  const placedReloadSettled = useRef(false);
  const staleReread = useRef(false);
  const confirmSlot = useWriteSlot<"confirm">();
  const openingLife = useRef(0);
  useLayoutEffect(() => {
    return () => {
      openingLife.current += 1;
    };
  }, [request.hostId, request.opening]);

  useEffect(() => {
    if (!asking || placementNoted.current) return;
    if (placement.kind === "pending") return;
    placementNoted.current = true;
    const giveUp = (): void => {
      noteComputerPlacement({
        from: request.from,
        clearFixedDestination: false,
        environmentChanged: false,
      });
      if (confirmPlaced) setConfirmError(SETTINGS_REFUSED_MESSAGE);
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
    setReloadingPlacement(true);
    void planQuery.refetch();
  }, [
    asking,
    confirmPlaced,
    destination,
    noteComputerPlacement,
    placement,
    planQuery,
    request.from,
  ]);

  useEffect(() => {
    if (!reloadingPlacement || planQuery.isFetching || !planQuery.isError) {
      return;
    }
    if (placedReloadSettled.current) return;
    placedReloadSettled.current = true;
    setReloadingPlacement(false);
  }, [planQuery, reloadingPlacement]);

  useEffect(() => {
    if (!(planQuery.error instanceof OnePlanMovePlanStaleError)) return;
    if (staleReread.current) return;
    staleReread.current = true;
    setStalePlanReads(1);
    setStaleNotice(true);
    void planQuery.refetch();
  }, [planQuery]);

  const review = useMemo(
    () =>
      planQuery.data === undefined
        ? null
        : buildMoveReview({
            plan: planQuery.data.plan,
            hostName,
            destination: reviewDestination,
          }),
    [hostName, planQuery.data, reviewDestination],
  );

  const dn = destinationLabel(reviewDestination);
  const unread = renderUnreadPlan({
    title: `Move ${hostName} to ${dn}`,
    pending: planQuery.isPending,
    fetching: planQuery.isFetching,
    error: planQuery.error,
    review,
    asking,
    planPlaced,
    reloadingPlacement,
    stalePlanReads,
    onRetry: () => {
      redialHostForRetry(request.hostId);
      void planQuery.refetch();
    },
    onBack,
    onClose,
  });
  if (planQuery.data === undefined || review === null) {
    return (
      unread ?? (
        <LoadingPlanView
          title={`Move ${hostName} to ${dn}`}
          onBack={onBack}
          onClose={onClose}
        />
      )
    );
  }

  const reading = planQuery.data;
  const providers = leave.leaveMetadata.list?.providers ?? [];
  const confirmPending = confirmSlot.holder !== null;
  const handleConfirm = (): void => {
    const release = confirmSlot.take("confirm");
    if (release === null) return;
    const life = openingLife.current;
    const pressedBy = signedInUserId(useAuthStore.getState());
    const act = useSettingsEnvironmentPickStore
      .getState()
      .startMove(request.hostId);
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
    const sourceEnvironmentId =
      request.from === "local"
        ? null
        : (reading.target.sourceSnapshot?.environmentId ??
          currentEnvironmentId);
    let dispatched: PendingMove | null = null;
    const onDispatch = (acceptanceId: string) => {
      if (pressedBy === null || !ownsPress()) return;
      dispatched = {
        userId: pressedBy,
        act,
        executing: true,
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
          commitGeneration: reading.plan.sharingGeneration + 1,
          destinationKind: destination.kind,
          targetEnvironmentId:
            reading.plan.targetEnvironmentId ?? targetTeamEnvId,
        },
      };
      useSettingsEnvironmentPickStore.getState().waitForMove(dispatched);
    };
    void confirm
      .mutateAsync({ reading, profileMode, profileSignIns, onDispatch })
      .then((outcome) => {
        const current = pressCurrent();
        const open = current && openingLife.current === life;
        if (outcome.kind === "completed") {
          // The host's results, never dismissal, decide which it used.
          returnClaims(true);
          if (!current) leave.leaveAccounts.settle(outcome.profileResults);
        } else if (outcome.kind !== "lost") returnClaims(open);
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
          setConfirmPlaced,
          setConfirmError,
          refetchPlan: () => {
            void planQuery.refetch();
          },
          onClose,
          onPending,
          openingCurrent: openingLife.current === life,
          accountCurrent: current,
        });
      })
      .catch((error: unknown) => {
        const open = pressCurrent() && openingLife.current === life;
        returnClaims(open);
        if (open && error instanceof Error) setConfirmError(error.message);
      })
      .finally(() => {
        if (dispatched !== null)
          useSettingsEnvironmentPickStore.getState().forgetMove(dispatched);
        release();
      });
  };

  return (
    <>
      <OnePlanMoveReviewView
        review={review}
        destination={reviewDestination}
        staleNotice={staleNotice}
        confirmPending={confirmPending}
        confirmDisabled={leave.previewPending || planQuery.isFetching || asking}
        confirmError={confirmError}
        footerWarning={isIntoTeam(direction) ? <TeamTransferWarning /> : null}
        extraContent={
          <RouteExtraContent
            hostId={request.hostId}
            direction={direction}
            currentEnvironmentId={currentEnvironmentId ?? targetTeamEnvId}
            personalProfiles={leave.personalProfiles}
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
        <p className="text-ui-xs text-muted-foreground">{GIVE_RESTARTS_ONCE}</p>
      ) : null}
      {props.direction === "team_to_local" || isIntoTeam(props.direction) ? (
        <ClaimRunningWork
          hostId={props.hostId}
          environmentId={props.currentEnvironmentId}
        />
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
): boolean {
  return (planPlaced || confirmPlaced) && !placementAttempted;
}

function renderUnreadPlan(input: {
  readonly title: string;
  readonly pending: boolean;
  readonly fetching: boolean;
  readonly error: Error | null;
  readonly review: MoveReview | null;
  readonly asking: boolean;
  readonly planPlaced: boolean;
  readonly reloadingPlacement: boolean;
  readonly stalePlanReads: number;
  readonly onRetry: () => void;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
}): ReactNode | null {
  const rereadingStalePlan =
    input.error instanceof OnePlanMovePlanStaleError &&
    (input.stalePlanReads === 0 || input.fetching);
  if (
    input.pending ||
    input.reloadingPlacement ||
    (input.asking && input.planPlaced) ||
    rereadingStalePlan
  ) {
    return (
      <LoadingPlanView
        title={input.title}
        onBack={input.onBack}
        onClose={input.onClose}
      />
    );
  }
  if (input.error !== null || input.review === null) {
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
  return null;
}

function useComputerPlacement(
  hostId: string,
  enabled: boolean,
): ComputerPlacement {
  const envList = useEnvironmentListQuery(enabled);
  const environments = envList.data?.environments ?? [];
  const ids = environments.map((env) => env.environmentId);
  const lists = useEnvironmentHostLists(ids, enabled && envList.isSuccess);
  return computerPlacement({
    hostId,
    environmentsAnswered: envList.isSuccess,
    environmentsFailed: envList.isError,
    environments,
    hostsByEnvironmentId: lists.hostsByEnvironmentId,
    failedEnvironmentIds: lists.failedEnvironmentIds,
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
          className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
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
  readonly hostId: string;
  readonly row: EnvironmentMovePersonalProfile;
  readonly onDone: (hostId: string, address: string) => void;
}): ReactNode {
  const { hostId, row, onDone } = props;
  const client = useHostClientForHostId(hostId);
  const wait = useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => hostId,
  }).mutateAsync;
  useEffect(() => {
    const abort = new AbortController();
    const cancelled = (): boolean => abort.signal.aborted;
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
        if (!abort.signal.aborted) {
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
  }, [hostId, onDone, row, wait]);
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
