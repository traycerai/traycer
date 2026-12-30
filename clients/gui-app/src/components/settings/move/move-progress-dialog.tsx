import { useRefreshMovedHostOwnership } from "@/hooks/auth/use-host-ownership";
import { refreshMovedHostLists } from "@/hooks/environment/environment-host-list-key";
import { isGithubConnector, githubConnectorLabel } from "./connector-labels";
import { stopCleanup } from "./stop-cleanup";
import {
  FAILURE_REASONS,
  itemLabel,
} from "@/components/settings/personal/personal-page-status";
import { ownValue } from "@/lib/own-value";
import {
  type DisplayedMove,
  updateMove,
  useMoveActivities,
  useMoveActivityBridge,
} from "@/stores/settings/move-activity";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { UpdateProgressBar } from "@/components/host/update-progress-bar";
import { OverviewCardDetailsLine } from "@/components/settings/details/overview-card-details-line";
import type { OverviewCardLineProps } from "@/components/settings/environment/overview-card-line-props";
import {
  MoveExportDiagnosticsButton,
  MoveRetryButton,
} from "@/components/settings/move/move-progress-line";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  hostSettingsCardState,
  type HostSettingsCardState,
  moveItemCounts,
  moveProgressText,
  moveStoppedText,
} from "@/components/settings/panels/host-overview-settings-card-model";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HostScopeGate,
  UnreachableNotice,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  unreachableNoticeTitle,
  vanishedNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import {
  useHostReadRefusal,
  type HostReadRefusal,
} from "@/components/settings/host-scope/use-host-read-refusal";
import {
  useNamedHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import {
  useBindingAnswer,
  useInventoryAnswer,
} from "@/components/settings/panels/use-overview-inventory";
import {
  setupFinishedApplying,
  useMoveVerdict,
} from "@/hooks/environment/use-one-plan-move";
import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { hostQueryKeys } from "@/lib/query-keys";
import { useEnvironmentHostReadQuery } from "@/hooks/environment/use-environment-host-read-query";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import {
  moveAwaitsConsent,
  moveStoppedReason,
} from "@/lib/environment/move-in-progress";
import { doorStateRefusesForGood } from "@traycer-clients/shared/host-transport/host-door-state";
import { useHostDoorState } from "@/stores/host/host-door-state-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useAnsweredSinceMount } from "@/components/settings/move/answered-this-opening";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  useSettingsEnvironmentPickStore,
  type PendingMove,
} from "@/stores/settings/settings-environment-pick-store";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import { useHostQueryEntryHash } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useMoveProgressDialogStore,
  type MoveProgressDialogTarget,
} from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";

const MOVE_DONE_REREAD_MS = 500;
/** No re-read starts later than this after the finish, so none at or after the close. */
const MOVE_DONE_LAST_REREAD_MS = DONE_CLOSE_DELAY_MS - MOVE_DONE_REREAD_MS;
const LATER_TEAM_BINDING_RETRY_MS = 2000;

type LaterTeamBindingVerdict =
  | "not_needed"
  | "waiting"
  | "matched"
  | "displaced";

/**
 * The accepted move's progress, from the moment the computer took the
 * acceptance: that it runs, with no count; once the computer runs Personal,
 * that it does, with the count from the completed move, and the
 * dialog closes itself; on a stop, today's stopped line
 * with Retry and Export diagnostics, open until the person closes it. Read
 * from the computer's own `environment.status`, the read the Overview card
 * and the Local row show the move from. Closing it does not stop the move.
 */
export function MoveProgressDialog(): ReactNode {
  const target = useMoveProgressDialogStore((state) => state.target);
  const closeDialog = useMoveProgressDialogStore((state) => state.closeDialog);
  const pending = useSettingsEnvironmentPickStore(
    (state) => state.pendingMoves,
  );
  const userId = useAuthStore(signedInUserId);
  useRefreshMovedHostOwnership(userId);
  useMoveActivityBridge(userId);
  const activities = useMoveActivities();
  return (
    <>
      {Array.from(activities.values()).map((entry) =>
        entry.userId === userId &&
        entry.acceptanceId !== null &&
        !pending.some(({ move }) => move.attemptId === entry.attemptId) ? (
          <PendingMoveWatch
            key={entry.attemptId}
            pending={{
              userId,
              act: -1,
              observing: true,
              committed: entry.committed,
              move: { ...entry, acceptanceId: entry.acceptanceId },
            }}
          />
        ) : null,
      )}
      {pending.map((entry) =>
        entry.userId === userId ? (
          <PendingMoveWatch
            key={JSON.stringify([
              entry.userId,
              entry.move.hostId,
              entry.move.acceptanceId,
              entry.act,
            ])}
            pending={entry}
          />
        ) : null,
      )}
      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        {target === null ? null : (
          <MoveProgressDialogBody
            key={target.acceptanceId ?? target.planId ?? target.hostId}
            target={target}
            onClose={closeDialog}
          />
        )}
      </Dialog>
    </>
  );
}

function useProgressAnswer(
  target: MoveProgressDialogTarget,
  answer: EnvironmentStatusResponseV14 | null,
) {
  const activity = useMoveActivities((entries) =>
    target.attemptId === undefined
      ? null
      : (entries.get(target.attemptId) ?? null),
  );
  if (target.attemptId === undefined) return { activity, data: answer };
  if (!activity || activity.silent || !answer || activity.acceptanceId === null)
    return { activity, data: null };
  const stage = matchingMoveStage(
    { ...activity, acceptanceId: activity.acceptanceId },
    answer,
    activity.committed,
    false,
  );
  const data =
    stage === "moving" || (activity.stopped && stage === "move_stopped")
      ? answer
      : null;
  return { activity, data };
}

export function MoveProgressDialogBody(props: {
  readonly inline?: boolean;
  readonly target: MoveProgressDialogTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target, onClose } = props;
  const destinationLabel = target.destinationLabel ?? "Personal";
  const destinationKind = target.destinationKind ?? "personal";
  const client = useHostClientForHostId(target.hostId);
  const scope = useNamedHostScope(target.hostId);
  const status = useEnvironmentStatusRead(client, target.hostId, true);
  const queryClient = useQueryClient();
  const statusHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "environment.status"
  >({
    client,
    method: "environment.status",
    params: {},
    cacheKeyIdentity: undefined,
  });
  // The status cached when the dialog opened is from before the accept: a
  // finish, a stop or a count is read only from an answer since.
  const answer = useAnsweredSinceMount(queryClient, statusHash, status.data);
  // A live answer can still describe the previous move on this computer.
  // Only the observer can establish a one-plan stop or finish.
  const { activity, data } = useProgressAnswer(target, answer);
  const describeProgress =
    target.attemptId === undefined ? hostSettingsCardState : moveProgressState;
  const state = data === null ? null : describeProgress(data);
  const onDestination =
    data !== null &&
    computerOnDestination(
      data,
      destinationKind,
      destinationLabel,
      target.commitGeneration ?? null,
    );
  const { verdict: laterTeamBinding, bindingCurrent } =
    useKnownTeamLaterBinding({ target, destinationKind, client, data });
  // An unknown execute is settled by PendingMoveWatch alone. A different
  // acceptance can move the computer to another team at the same generation.
  const moved = useFinishSeen(
    targetMoveFinished({
      target,
      onDestination,
      laterTeamBinding,
      state,
      data,
    }),
  );
  useEffect(() => {
    // A layout effect can revoke a binding after render. Verify it before
    // latching Done or closing the opening that requested the read.
    if (
      moved ||
      useMoveProgressDialogStore.getState().target !== target ||
      (bindingCurrent !== null && !bindingCurrent())
    )
      return;
    if (laterTeamBinding === "displaced") onClose();
    if (laterTeamBinding === "matched")
      useMoveProgressDialogStore.setState({
        target: { ...target, verified: true },
      });
  }, [bindingCurrent, laterTeamBinding, moved, onClose, target]);
  const finishedAt = useRef<number | null>(null);
  // Opened only after the accept, on a computer that had not moved: `moved`
  // turning true is this move finishing. A close before the timer fires
  // unmounts this body, which clears it.
  useEffect(() => {
    if (!moved) return;
    finishedAt.current ??= Date.now();
    const timer = setTimeout(
      onClose,
      target.attemptId ? 2000 : DONE_CLOSE_DELAY_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [moved, onClose, target.attemptId]);
  const itemTotal = appliedAtFinish(target, moved, data);
  const awaitingCount =
    destinationKind === "personal" && moved && itemTotal === null;
  // While the finished view waits on its count, this host's status is asked
  // again, until MOVE_DONE_LAST_REREAD_MS after the finish, and never over a
  // read in flight.
  const rereadInFlight = useRef(false);
  useEffect(() => {
    if (!awaitingCount) return;
    const interval = setInterval(() => {
      const finished = finishedAt.current;
      if (
        finished === null ||
        Date.now() - finished > MOVE_DONE_LAST_REREAD_MS
      ) {
        clearInterval(interval);
        return;
      }
      const query = queryClient.getQueryCache().get(statusHash);
      if (rereadInFlight.current || query?.state.fetchStatus === "fetching")
        return;
      rereadInFlight.current = true;
      void queryClient
        .invalidateQueries({
          predicate: (entry) => entry.queryHash === statusHash,
        })
        .finally(() => {
          rereadInFlight.current = false;
        });
    }, MOVE_DONE_REREAD_MS);
    return () => {
      clearInterval(interval);
    };
  }, [awaitingCount, queryClient, statusHash]);
  // The legacy sheet has no commit generation. Only a return to Local
  // after seeing the move can retire it. A one-plan move instead needs a
  // settled placement at a later generation to prove displacement.
  const pastAccept = useRef(false);
  const kind = state?.kind ?? null;
  useEffect(() => {
    if (
      target.commitKnown === false ||
      target.commitGeneration !== undefined ||
      destinationKind !== "personal"
    )
      return;
    if (kind === "moving" || kind === "move_stopped") {
      pastAccept.current = true;
      return;
    }
    if (
      (kind === "local" || kind === "other") &&
      pastAccept.current &&
      !moved &&
      !onDestination
    )
      onClose();
  }, [
    target.commitKnown,
    target.commitGeneration,
    destinationKind,
    kind,
    moved,
    onDestination,
    onClose,
  ]);
  const lineProps: OverviewCardLineProps | null =
    client === null || data === null
      ? null
      : {
          client,
          hostId: target.hostId,
          hostName: target.hostName,
          status: data,
        };
  const absence = useMoveAway(
    target,
    scope,
    statusReadError(queryClient, statusHash, status.isError),
    activity,
  );
  const view = moveDialogView({
    target,
    destinationLabel,
    destinationKind,
    state,
    finished: moved,
    itemTotal,
    owedCounts: owedMoveCounts(state, data),
    statusReadFailed: status.isError,
    ...absence,
    client,
    lineProps,
    onClose,
  });
  if (props.inline)
    return (
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6 max-[28rem]:pb-safe-bottom"
        data-move-review=""
        data-testid="move-progress-dialog"
      >
        {view}
      </div>
    );
  return (
    <DialogContent
      className="sm:max-w-lg"
      showCloseButton={false}
      data-testid="move-progress-dialog"
    >
      {view}
    </DialogContent>
  );
}

interface MovingCounts {
  readonly applied: number;
  readonly total: number;
}

interface MoveAway {
  readonly scope: HostScope;
  /** Reads the computer again. */
  readonly retry: () => void;
}

/**
 * Whether the computer runs the environment this move goes to, whatever steps
 * are still owed.
 *
 * A committed one-plan move names the sharing generation its commit produced
 * (`commitGeneration`), and only a host that supports one-plan moves runs it.
 * For a Personal or team destination the computer has taken the move once it
 * reports that generation and is bound to that kind of environment with no
 * step owed (`moveDestination`: a generation alone can read Done for a move
 * that has since moved on). A null generation is never that: such a host
 * answers null before its first binding answer and, after a team return, until
 * a status read answers again. A Local destination is judged by the computer
 * being on its own planes with nothing owed, whatever the generation says: a
 * computer returned to Local may not have enrolled again, and never will if
 * nobody is signed in on it.
 *
 * A move opened without its commit (the move sheet's) is judged by what the
 * status shows of where the computer runs.
 */
function computerOnDestination(
  data: EnvironmentStatusResponseV14,
  destinationKind: "local" | "personal" | "team",
  destinationLabel: string,
  commitGeneration: number | null,
): boolean {
  if (commitGeneration === null)
    return runsDestination(data, destinationKind, destinationLabel);
  if (data.moveDestination !== null) return false;
  if (destinationKind === "local") return localRowCohort(data).kind === "local";
  if (destinationKind === "personal" && localRowCohort(data).kind !== "none") {
    return false;
  }
  const reached =
    data.sharingGeneration !== null &&
    data.sharingGeneration >= commitGeneration;
  return reached && data.principal?.kind === destinationKind;
}

/** A single decision controls both the Done view and any delayed navigation. */
function resolvePendingMove(
  pending: PendingMove,
  status: EnvironmentStatusResponseV14 | null,
): void {
  const landed = status !== null;
  const { move, userId, act } = pending;
  if (pending.observing) {
    if (move.attemptId) updateMove(move.attemptId, null);
    return;
  }
  const picks = useSettingsEnvironmentPickStore.getState();
  if (
    !picks.pendingMoves.includes(pending) ||
    picks.moveActs.get(move.hostId) !== act ||
    signedInUserId(useAuthStore.getState()) !== userId
  )
    return;
  if (move.attemptId) updateMove(move.attemptId, null);
  picks.forgetMove(pending);
  const application =
    status && move.attemptId ? applicationResult(status, pending) : undefined;
  settleReopenedDialog(move, landed, application);
  const followOnClose = pending.onResolved?.(landed, application);
  if (!landed) return;
  if (move.destinationKind === "local") {
    useOnePlanMoveStore.getState().keepLocal(move.hostId);
    pending.onLocal?.();
  }
  if (followOnClose) return;
  followMovedComputer({
    hostId: move.hostId,
    hostName: move.hostName,
    destination: { kind: move.destinationKind },
    targetEnvironmentId: move.targetEnvironmentId,
    commitGeneration: move.commitGeneration,
    act,
  });
}

// A terminal revision also includes writes the computer could not make.
function applicationResult(
  status: EnvironmentStatusResponseV14,
  pending: PendingMove,
): MoveProgressDialogTarget["application"] {
  const logins = pending.githubLogins ?? new Map<string, string>();
  if (pending.move.destinationKind === "local") {
    // Successful removals disappear from status, so there is no denominator.
    // A stopped host can forget the sharing generation before its next
    // status read. A later generation belongs to another stop.
    if (
      status.sharingGeneration !== null &&
      status.sharingGeneration !== pending.move.commitGeneration
    )
      return undefined;
    const cleanup = stopCleanup(status, logins);
    const failures = [...(cleanup?.failedLines ?? [])];
    if (cleanup?.pendingLine)
      failures.push({ id: "pending", text: cleanup.pendingLine });
    return { total: 0, applied: 0, failures };
  }
  if (!applyingOnDestination(true, pending.move, status)) return undefined;
  const counts = moveItemCounts(status);
  if (!counts.total) return undefined;
  const failures = status.items.flatMap((item) => {
    if (item.status !== "failed" && item.status !== "unsupported") return [];
    const { code } = item;
    const reason = ownValue(FAILURE_REASONS, code);
    const name = isGithubConnector(item)
      ? githubConnectorLabel(item.key, logins)
      : itemLabel(item);
    const label =
      item.status === "unsupported" ? "Update needed" : "Not applied";
    return [
      {
        id: JSON.stringify([item.kind, item.key, item.os]),
        text: [name, label, reason].filter(Boolean).join(" · "),
      },
    ];
  });
  return { ...counts, failures };
}

function settleReopenedDialog(
  move: PendingMove["move"],
  landed: boolean,
  application: MoveProgressDialogTarget["application"],
): void {
  const progress = useMoveProgressDialogStore.getState();
  const { target } = progress;
  if (
    target?.hostId === move.hostId &&
    target.acceptanceId === move.acceptanceId &&
    (target.attemptId !== undefined || target.commitKnown === false)
  ) {
    if (landed)
      useMoveProgressDialogStore.setState({
        target: {
          ...target,
          verified: true,
          ...(application && { application }),
        },
      });
    else progress.closeDialog();
  }
}

function sharingGenerationOf(binding: EnvironmentHostBinding): number | null {
  return "sharingGeneration" in binding &&
    typeof binding.sharingGeneration === "number"
    ? binding.sharingGeneration
    : null;
}

function evaluateLaterTeamBinding(input: {
  readonly hostId: string;
  readonly targetEnvironmentId: string;
  readonly statusGeneration: number;
  readonly binding: EnvironmentHostBinding;
}): "waiting" | "matched" | "displaced" {
  const { hostId, targetEnvironmentId, statusGeneration, binding } = input;
  if (binding.hostId !== hostId) return "waiting";
  if (!binding.explicit || binding.environment.ownerKind !== "organization") {
    return "waiting";
  }
  const bindingGeneration = sharingGenerationOf(binding);
  if (bindingGeneration !== null && bindingGeneration !== statusGeneration) {
    return "waiting";
  }
  return binding.environment.environmentId === targetEnvironmentId
    ? "matched"
    : "displaced";
}

interface LaterTeamBindingSpec {
  readonly targetEnvironmentId: string;
  readonly statusGeneration: number;
  readonly subject: string;
}

function laterTeamBindingSpec(input: {
  readonly target: MoveProgressDialogTarget;
  readonly destinationKind: "local" | "personal" | "team";
  readonly data: EnvironmentStatusResponseV14 | null;
}): LaterTeamBindingSpec | "displaced" | null {
  const { target, destinationKind, data } = input;
  const { commitGeneration, targetEnvironmentId } = target;
  const statusGeneration = data?.sharingGeneration ?? null;
  if (
    target.attemptId !== undefined ||
    target.commitKnown === false ||
    target.verified === true ||
    typeof commitGeneration !== "number" ||
    statusGeneration === null ||
    statusGeneration <= commitGeneration
  ) {
    return null;
  }
  const actual = settledActualPlacement(data ?? undefined);
  if (actual === null) return null;
  if (actual !== destinationKind) return "displaced";
  if (actual !== "team" || typeof targetEnvironmentId !== "string") return null;
  return {
    targetEnvironmentId,
    statusGeneration,
    subject: JSON.stringify([
      target.acceptanceId ?? target.planId ?? target.hostId,
      targetEnvironmentId,
      statusGeneration,
    ]),
  };
}

function resolveLaterTeamBindingVerdict(input: {
  readonly spec: LaterTeamBindingSpec | "displaced" | null;
  readonly hostId: string;
  readonly answer: {
    readonly data: EnvironmentHostBinding;
    readonly isCurrent: () => boolean;
  } | null;
}): LaterTeamBindingVerdict {
  const { spec, hostId, answer } = input;
  if (spec === null) return "not_needed";
  if (spec === "displaced") return "displaced";
  if (answer === null || !answer.isCurrent()) return "waiting";
  return evaluateLaterTeamBinding({
    hostId,
    targetEnvironmentId: spec.targetEnvironmentId,
    statusGeneration: spec.statusGeneration,
    binding: answer.data,
  });
}

/**
 * On a known commit, a status settled at a higher sharing generation may
 * already reflect a subsequent move. The status distinguishes Local and
 * Personal, but only a current binding can distinguish two teams.
 */
function useKnownTeamLaterBinding(input: {
  readonly target: MoveProgressDialogTarget;
  readonly destinationKind: "local" | "personal" | "team";
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly data: EnvironmentStatusResponseV14 | null;
}): {
  readonly verdict: LaterTeamBindingVerdict;
  readonly bindingCurrent: (() => boolean) | null;
} {
  const { target, client } = input;
  const spec = laterTeamBindingSpec(input);
  const userId = useAuthStore(signedInUserId);
  const active =
    spec !== null &&
    spec !== "displaced" &&
    userId !== null &&
    userId.length > 0;
  const placement = useEnvironmentHostReadQuery(client, target.hostId, active);
  const query = placement.kind === "binding" ? placement.query : null;
  const answer = useBindingAnswer(
    active ? query : null,
    active ? spec.subject : null,
    target.hostId,
    userId,
  );
  const verdict = resolveLaterTeamBindingVerdict({
    spec,
    hostId: target.hostId,
    answer,
  });
  const refetch = query?.refetch;
  const shouldRetry =
    active &&
    verdict === "waiting" &&
    query?.isFetching === false &&
    (query.isError || answer !== null);
  useEffect(() => {
    if (!shouldRetry || refetch === undefined) return;
    const timer = setTimeout(
      () => void refetch({ cancelRefetch: false }),
      LATER_TEAM_BINDING_RETRY_MS,
    );
    return () => clearTimeout(timer);
  }, [shouldRetry, refetch]);
  return { verdict, bindingCurrent: answer?.isCurrent ?? null };
}

function targetMoveFinished(input: {
  readonly target: MoveProgressDialogTarget;
  readonly onDestination: boolean;
  readonly laterTeamBinding: LaterTeamBindingVerdict;
  readonly state: HostSettingsCardState | null;
  readonly data: EnvironmentStatusResponseV14 | null;
}): boolean {
  if (input.target.verified === true) return true;
  if (input.target.attemptId !== undefined) return false;
  if (input.laterTeamBinding !== "not_needed") return false;
  return (
    input.target.commitKnown !== false &&
    input.onDestination &&
    moveSettled(input.state, input.data)
  );
}

function settledActualPlacement(
  data: EnvironmentStatusResponseV14 | undefined,
): "local" | "personal" | "team" | null {
  if (
    data === undefined ||
    data.moveDestination !== null ||
    !moveSettled(hostSettingsCardState(data), data)
  ) {
    return null;
  }
  if (localRowCohort(data).kind === "local") return "local";
  return data.principal?.kind ?? null;
}

function observedPlacement(
  data: EnvironmentStatusResponseV14 | undefined,
  move: PendingMove["move"],
  committed: boolean,
) {
  if (
    data &&
    move.attemptId &&
    setupFinishedApplying(data) &&
    applyingOnDestination(committed, move, data)
  ) {
    return move.destinationKind;
  }
  return settledActualPlacement(data);
}

function pendingWatchCandidate(input: {
  readonly actual: "local" | "personal" | "team" | null;
  readonly destinationKind: PendingMove["move"]["destinationKind"];
  readonly advanced: boolean;
  readonly generation: number | null;
}): boolean {
  return (
    input.actual === input.destinationKind &&
    (input.advanced || (input.actual === "local" && input.generation === null))
  );
}

// First start applies the destination's settings after the handover. These
// have no move item counts, but use the same setup retry on failure.
function moveProgressState(
  data: EnvironmentStatusResponseV14,
): HostSettingsCardState {
  if (data.setup?.stage !== "applying") return hostSettingsCardState(data);
  const reason = moveStoppedReason(data.setup.state);
  return reason === null
    ? { kind: "moving", applied: 0, total: 0 }
    : { kind: "move_stopped", reason, left: 0 };
}

function applyingOnDestination(
  committed: boolean,
  move: PendingMove["move"],
  data: EnvironmentStatusResponseV14,
): boolean {
  return (
    committed &&
    data.sharingGeneration === move.commitGeneration &&
    data.moveDestination === null &&
    (!data.move || data.move.acceptanceId === move.acceptanceId) &&
    runsDestination(data, move.destinationKind, "Team")
  );
}

function unrecordedProgress(
  data: EnvironmentStatusResponseV14,
  stage: HostSettingsCardState["kind"],
) {
  if (data.move) return null;
  return stage === "moving" || stage === "move_stopped" ? stage : null;
}

function matchingMoveStage(
  move: PendingMove["move"],
  data: EnvironmentStatusResponseV14,
  committed: boolean,
  candidate: boolean,
): HostSettingsCardState["kind"] | null {
  const generation = data.sharingGeneration;
  const stage = hostSettingsCardState(data).kind;

  // A host applying the move may still hold its source generation. Idle
  // answers there, an older move and an unversioned host prove nothing.
  const current = generation === move.commitGeneration;
  if (!current && generation !== move.commitGeneration - 1) return null;
  if (data.setup?.stage === "applying") {
    if (!applyingOnDestination(committed, move, data)) return null;
    return moveProgressState(data).kind;
  }
  if (data.move && data.move.state !== "done")
    return data.move.acceptanceId === move.acceptanceId ? stage : null;
  if (data.moveDestination?.kind === move.destinationKind) return stage;
  if (!current || !committed || data.moveDestination !== null) return null;
  if (candidate) return stage;
  return unrecordedProgress(data, stage);
}

function useCommittedHostLists(
  move: PendingMove["move"],
  userId: string,
  committed: boolean,
) {
  const client = useQueryClient();
  const { sourceEnvironmentId, targetEnvironmentId, acceptanceId, hostId } =
    move;
  useEffect(() => {
    if (committed)
      refreshMovedHostLists(client, userId, {
        sourceEnvironmentId,
        targetEnvironmentId,
        hostId,
      });
  }, [
    client,
    committed,
    userId,
    acceptanceId,
    sourceEnvironmentId,
    targetEnvironmentId,
    hostId,
  ]);
}

/**
 * Mounted independently of the dialog. Retire pre-execute reads, including
 * a first request with no data, and require a live answer for this press.
 */
function PendingMoveWatch({
  pending,
}: {
  readonly pending: PendingMove;
}): ReactNode {
  const { move, userId } = pending;
  const client = useHostClientForHostId(move.hostId);
  const door = useHostDoorState(move.hostId);
  const supported = useHostMethodSupport(move.hostId, "environment.status");
  const query = useEnvironmentStatusQuery(move.hostId, {
    client,
    options: { enabled: supported === true, poll: true },
  });
  // Only the server can close this acceptance, even while the computer
  // is unreachable or still moving. A commit also needs settled placement.
  const receipt = useMoveVerdict(
    move,
    userId,
    !pending.committed && !pending.executing,
  );
  const freshVerdict =
    receipt.isSuccess && receipt.isFetchedAfterMount ? receipt.data.kind : null;
  const verdict = pending.committed ? "committed" : freshVerdict;
  useCommittedHostLists(move, userId, verdict === "committed");
  const status = useInventoryAnswer(
    hostQueryKeys.method<HostRpcRegistry, "environment.status">(
      move.hostId,
      "environment.status",
      {},
    ),
    query,
    JSON.stringify([
      move.acceptanceId,
      pending.executing === true,
      move.attemptId !== undefined && verdict === "committed",
    ]),
  );
  const data = status?.data;
  const actual = observedPlacement(data, move, verdict === "committed");
  const generation = data?.sharingGeneration ?? null;
  const advanced = generation !== null && generation >= move.commitGeneration;
  const candidate = pendingWatchCandidate({
    actual,
    destinationKind: move.destinationKind,
    advanced,
    generation,
  });
  const attemptId = move.attemptId;
  useEffect(() => {
    if (attemptId === undefined) return;
    if (verdict === "committed") updateMove(attemptId, { committed: true });
    if (
      door !== null &&
      door.kind !== "host-claimed" &&
      doorStateRefusesForGood(door.kind)
    ) {
      resolvePendingMove(pending, null);
      return;
    }
    if (!status?.isCurrent() || !data) return;
    const stage = matchingMoveStage(
      move,
      data,
      verdict === "committed",
      candidate,
    );
    if (stage !== null)
      updateMove(attemptId, {
        lastAnswer: status.answeredAt,
        stopped: stage === "move_stopped",
      });
  }, [attemptId, pending, door, status, data, candidate, move, verdict]);
  useEffect(() => {
    if (pending.executing) return;
    if (verdict === "closed") {
      resolvePendingMove(pending, null);
      return;
    }
    if (status === null || !status.isCurrent() || actual === null) return;
    if (advanced && actual !== move.destinationKind) {
      resolvePendingMove(pending, null);
      return;
    }
    if (candidate && actual === "local" && verdict === "committed")
      resolvePendingMove(pending, status.data);
  }, [pending, status, actual, advanced, candidate, move, verdict]);
  if (pending.executing || !candidate || actual === "local" || status === null)
    return null;
  return (
    <ConfirmPlacement
      pending={pending}
      statusCurrent={status.isCurrent}
      status={status.data}
      committed={verdict === "committed"}
    />
  );
}

type PendingPlacementVerdict = "waiting" | "matched" | "mismatched";

function evaluatePendingPlacementBinding(input: {
  readonly move: PendingMove["move"];
  readonly statusGeneration: number | null;
  readonly binding: EnvironmentHostBinding;
}): PendingPlacementVerdict {
  const { move, statusGeneration, binding } = input;
  if (binding.hostId !== move.hostId) return "waiting";
  const bindingGeneration = sharingGenerationOf(binding);
  if (
    statusGeneration !== null &&
    bindingGeneration !== null &&
    bindingGeneration !== statusGeneration
  ) {
    return "waiting";
  }
  const matches =
    binding.explicit === (move.destinationKind === "team") &&
    binding.environment.environmentId === move.targetEnvironmentId;
  return matches ? "matched" : "mismatched";
}

/** The generation alone cannot distinguish two moves to different teams.
 * Read the exact host or pool binding afresh after the qualifying status.
 */
function ConfirmPlacement({
  pending,
  statusCurrent,
  status,
  committed,
}: {
  readonly pending: PendingMove;
  readonly statusCurrent: () => boolean;
  readonly status: EnvironmentStatusResponseV14;
  readonly committed: boolean;
}): ReactNode {
  const generation = status.sharingGeneration;
  const { move } = pending;
  const client = useHostClientForHostId(move.hostId);
  const placement = useEnvironmentHostReadQuery(client, move.hostId, true);
  const query = placement.kind === "binding" ? placement.query : null;
  const answer = useBindingAnswer(
    query,
    JSON.stringify([move.acceptanceId, generation]),
    move.hostId,
    pending.userId,
  );
  const verdict: PendingPlacementVerdict =
    answer !== null && answer.isCurrent()
      ? evaluatePendingPlacementBinding({
          move,
          statusGeneration: generation,
          binding: answer.data,
        })
      : "waiting";
  const refetch = query?.refetch;
  const isError = query?.isError === true;
  const dataUpdatedAt = query?.dataUpdatedAt ?? 0;
  const errorUpdatedAt = query?.errorUpdatedAt ?? 0;
  const shouldRetry =
    query?.isFetching === false &&
    (isError || (verdict === "waiting" && answer !== null));
  useEffect(() => {
    if (!shouldRetry || refetch === undefined) return;
    const timer = setTimeout(
      () => void refetch({ cancelRefetch: false }),
      isError ? 5000 : LATER_TEAM_BINDING_RETRY_MS,
    );
    return () => clearTimeout(timer);
  }, [shouldRetry, refetch, isError, dataUpdatedAt, errorUpdatedAt]);
  useEffect(() => {
    if (
      answer === null ||
      !answer.isCurrent() ||
      !statusCurrent() ||
      verdict === "waiting"
    ) {
      return;
    }
    // The binding effect runs before its parent. Record a simultaneous
    // receipt before retirement can release the provisional claim.
    if (committed && move.attemptId)
      updateMove(move.attemptId, { committed: true });
    if (verdict === "mismatched") {
      resolvePendingMove(pending, null);
      return;
    }
    if (committed) resolvePendingMove(pending, status);
  }, [
    pending,
    answer,
    verdict,
    statusCurrent,
    status,
    committed,
    move.attemptId,
  ]);
  return null;
}

/** Where the status says the computer runs, for a move opened without its commit. */
function runsDestination(
  data: EnvironmentStatusResponseV14,
  destinationKind: "local" | "personal" | "team",
  destinationLabel: string,
): boolean {
  switch (destinationKind) {
    case "personal":
      return (
        data.principal?.kind === "personal" &&
        localRowCohort(data).kind === "none"
      );
    case "local":
      return localRowCohort(data).kind === "local";
    case "team":
      return (
        data.principal?.kind === "team" &&
        (destinationLabel === "Team" ||
          data.principal.teamName === destinationLabel)
      );
  }
}

function setupSettled(data: EnvironmentStatusResponseV14): boolean {
  if (data.setup === null) return true;
  if (data.setup.stage === "done" && data.setup.state === "done") return true;
  return localRowCohort(data).kind === "local" && moveAwaitsConsent(data);
}

/**
 * Whether a computer on the destination has nothing left to run: no move
 * stage under way and no setup stage (a first start can still be applying
 * after the follow). Setup answers null or done once the host has nothing
 * owed, or rests at `moving_settings`/`awaiting_consent` on an un-migrated
 * Local computer; the host keeps `moving_settings` running until a follow
 * has landed.
 */
function moveSettled(
  state: HostSettingsCardState | null,
  data: EnvironmentStatusResponseV14 | null,
): boolean {
  if (state === null || data === null || data.moveDestination !== null) {
    return false;
  }
  if (state.kind === "moving" || state.kind === "move_stopped") return false;
  return setupSettled(data);
}

/** What the finished move applied, once the status shows it finished; null before. */
function appliedAtFinish(
  target: MoveProgressDialogTarget,
  finished: boolean,
  data: EnvironmentStatusResponseV14 | null,
): number | null {
  if (!finished || target.destinationKind === "local") return null;
  if (target.attemptId !== undefined)
    return target.application?.total ?? target.movedCount ?? null;
  if ((target.destinationKind ?? "personal") !== "personal") return null;
  return target.movedCount ?? (data === null ? null : completedMoveCount(data));
}

/** The count of a move that still owes uploads; null while it owes none. */
function owedMoveCounts(
  state: HostSettingsCardState | null,
  data: EnvironmentStatusResponseV14 | null,
): MovingCounts | null {
  return state?.kind === "moving" &&
    data !== null &&
    data.pendingUploads.length > 0
    ? state
    : null;
}

/** The finished move, then the away notice, the stopped move and, failing all three, the moving view. */
function moveDialogView(input: {
  readonly target: MoveProgressDialogTarget;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly state: HostSettingsCardState | null;
  readonly finished: boolean;
  readonly itemTotal: number | null;
  /** The count of a move that still owes uploads; null while it owes none. */
  readonly owedCounts: MovingCounts | null;
  readonly statusReadFailed: boolean;
  readonly away: MoveAway | null;
  /** A committed move's can't-reach line while the computer cannot be read. */
  readonly cantReach: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly lineProps: OverviewCardLineProps | null;
  readonly onClose: () => void;
}): ReactNode {
  const { target, destinationLabel, destinationKind, state, away } = input;
  if (input.finished) {
    return (
      <MoveDoneView
        hostName={target.hostName}
        destinationLabel={destinationLabel}
        destinationKind={destinationKind}
        application={target.application}
        itemTotal={input.itemTotal}
        steady={target.attemptId !== undefined}
        onDone={input.onClose}
      />
    );
  }
  if (away !== null) {
    return <MoveAwayView hostName={target.hostName} away={away} />;
  }
  const stillOnOwnSettings =
    target.attemptId === undefined &&
    destinationKind !== "local" &&
    !input.statusReadFailed &&
    input.cantReach === null &&
    input.lineProps !== null &&
    localRowCohort(input.lineProps.status).kind === "local";
  if (state?.kind === "move_stopped") {
    return (
      <MoveStoppedView
        hostId={target.hostId}
        hostName={target.hostName}
        destinationLabel={destinationLabel}
        text={moveStoppedText(state.reason, state.left)}
        stillOnOwnSettings={stillOnOwnSettings}
        cantReach={input.cantReach}
        client={input.client}
        lineProps={input.lineProps}
      />
    );
  }
  return (
    <MovingView
      hostName={target.hostName}
      destinationLabel={destinationLabel}
      destinationKind={destinationKind}
      stillOnOwnSettings={stillOnOwnSettings}
      counts={input.owedCounts}
      cantReach={input.cantReach}
      lineProps={target.attemptId === undefined ? input.lineProps : null}
    />
  );
}

/** What the app can and cannot read of the moving computer, as the view shows it. */
function useMoveAway(
  target: MoveProgressDialogTarget,
  scope: HostScope,
  readError: HostRpcError | null,
  activity: DisplayedMove | null,
): { readonly away: MoveAway | null; readonly cantReach: string | null } {
  const lost = readError !== null && isHostTransportFailure(readError);
  const refusal = useHostReadRefusal(target.hostId);
  const door = useHostDoorState(target.hostId);
  if (target.attemptId !== undefined) {
    if (activity === null || activity.silent)
      return {
        away: null,
        cantReach: unreachableNoticeTitle({ name: target.hostName }),
      };
    if (!activity.stopped) return { away: null, cantReach: null };
  }
  const committed = target.planId !== undefined;
  return {
    away: moveAway({
      scope,
      refusal,
      doorRefused: door !== null && doorStateRefusesForGood(door.kind),
      lost,
      committed,
    }),
    cantReach:
      target.attemptId !== undefined
        ? null
        : cantReachLine({
            scope,
            hostName: target.hostName,
            lost,
            committed,
          }),
  };
}

/**
 * A computer that left the account or refuses this app (a sign-out there,
 * after which an accepted move still finishes) is not shown as moving or
 * stopped: its last answer is no longer news, and the scope's own notice
 * takes the view. A refusal is one whatever the connection does; a read the
 * connection lost is not one. So is a computer the app cannot reach, or one
 * whose last read the connection lost, for a move that was not committed
 * (opened without its plan).
 */
function moveAway(input: {
  readonly scope: HostScope;
  readonly refusal: HostReadRefusal;
  readonly doorRefused: boolean;
  readonly lost: boolean;
  readonly committed: boolean;
}): MoveAway | null {
  const { scope, refusal, doorRefused, lost, committed } = input;
  // A refused status read counts a lost connection too: that alone is no
  // refusal, but the door refusing for good is, with or without one.
  const refused = doorRefused || (refusal.refused && !lost);
  if (
    refused ||
    (!committed && lost) ||
    (!committed && scope.status === "unreachable") ||
    scope.status === "vanished"
  ) {
    return { scope, retry: refusal.retryStatus };
  }
  return null;
}

/**
 * The can't-reach words a committed move shows beside its moving or stopped
 * view while the computer cannot be read: it is restarting, as the move
 * expects, or it is gone, which only the next answer tells apart. `null`
 * while the computer answers.
 */
function cantReachLine(input: {
  readonly scope: HostScope;
  readonly hostName: string;
  readonly lost: boolean;
  readonly committed: boolean;
}): string | null {
  const { scope, hostName, lost, committed } = input;
  if (!committed || (!lost && scope.status !== "unreachable")) return null;
  return unreachableNoticeTitle(scope.host ?? { name: hostName });
}

/** The finished move's count, or every item applied once all are; `null` before. */
function completedMoveCount(
  status: EnvironmentStatusResponseV14,
): number | null {
  const move = status.move;
  if (move?.state === "done" && move.movedItemCount !== undefined)
    return move.movedItemCount;
  const { applied, total } = moveItemCounts(status);
  return applied === total && total > 0 ? total : null;
}

/**
 * Whether this dialog has seen the move finish, kept for its lifetime: a
 * computer that leaves the account after it, or stops answering, takes its
 * read away, not the finish.
 */
function useFinishSeen(finishedNow: boolean): boolean {
  const [seen, setSeen] = useState(false);
  if (finishedNow && !seen) setSeen(true);
  return seen || finishedNow;
}

/** The status read's failure while it stands, or null. */
function statusReadError(
  queryClient: QueryClient,
  hash: string,
  isError: boolean,
): HostRpcError | null {
  if (!isError) return null;
  const error = queryClient.getQueryCache().get(hash)?.state.error ?? null;
  return error instanceof HostRpcError ? error : null;
}

/** Also before the status shows the move under way: the accept was taken. */
function MovingView(props: {
  readonly hostName: string;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly stillOnOwnSettings: boolean;
  readonly counts: MovingCounts | null;
  readonly cantReach: string | null;
  readonly lineProps: OverviewCardLineProps | null;
}): ReactNode {
  const title = `Moving ${props.hostName} to ${props.destinationLabel}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      {props.destinationKind === "local" ? null : (
        <p data-testid="move-progress-dialog-progress">
          {moveProgressText(
            props.counts?.applied ?? 0,
            props.counts?.total ?? 0,
            props.destinationLabel,
          )}
        </p>
      )}
      <UpdateProgressBar percent={null} label={title} className={undefined} />
      <CantReachLine text={props.cantReach} />
      {props.stillOnOwnSettings ? (
        <DialogDescription>
          This computer keeps its own settings until the move finishes.
        </DialogDescription>
      ) : null}
      <DialogFooter>
        {props.lineProps === null ? null : (
          <OverviewCardDetailsLine {...props.lineProps} />
        )}
        <MoveProgressDialogClose />
      </DialogFooter>
    </>
  );
}

/** The notice's own sentence, as a line of the move's view. */
function CantReachLine(props: { readonly text: string | null }): ReactNode {
  return props.text === null ? null : (
    <p role="status" data-testid="move-progress-dialog-cant-reach">
      {props.text}
    </p>
  );
}

/** The scope's own away notice for this computer, in place of the move. */
function MoveAwayView(props: {
  readonly hostName: string;
  readonly away: MoveAway;
}): ReactNode {
  const { scope, retry } = props.away;
  // The notice below is the dialog's heading: its name makes the same claim.
  const title =
    scope.status === "vanished"
      ? vanishedNoticeTitle(scope.hostLabel)
      : unreachableNoticeTitle(scope.host ?? { name: props.hostName });
  return (
    <>
      <DialogHeader>
        <DialogTitle className="sr-only">{title}</DialogTitle>
      </DialogHeader>
      {scope.status !== "vanished" && scope.host !== null ? (
        <UnreachableNotice
          scope={scope}
          host={scope.host}
          retry={
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          }
        />
      ) : (
        <HostScopeGate scope={scope} skeleton={null}>
          {null}
        </HostScopeGate>
      )}
      <DialogFooter>
        <MoveProgressDialogClose />
      </DialogFooter>
    </>
  );
}

function MoveDoneView(props: {
  readonly steady: boolean;
  readonly hostName: string;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly application: MoveProgressDialogTarget["application"];
  readonly itemTotal: number | null;
  readonly onDone: () => void;
}): ReactNode {
  const { itemTotal } = props;
  const title = `${props.hostName} is on ${props.destinationLabel}`;
  const description =
    props.destinationKind === "local"
      ? "It uses its own settings from now. This closes by itself."
      : `It uses ${props.destinationLabel}'s settings from now. This closes by itself.`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      {itemTotal === null || itemTotal === 0 ? null : (
        <p data-testid="move-progress-dialog-done-count">
          {`${String(props.application?.applied ?? itemTotal)} of ${String(itemTotal)} items applied`}
        </p>
      )}
      {props.application?.failures.map((line) => (
        <p key={line.id}>{line.text}</p>
      ))}
      <UpdateProgressBar percent={100} label={title} className={undefined} />
      <DialogDescription>{description}</DialogDescription>
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          data-testid="move-progress-dialog-done"
          onClick={props.onDone}
        >
          {props.steady ? "Close" : "Done"}
        </Button>
      </DialogFooter>
    </>
  );
}

function MoveStoppedView(props: {
  readonly hostId: string;
  readonly hostName: string;
  readonly destinationLabel: string;
  readonly text: string;
  readonly stillOnOwnSettings: boolean;
  readonly cantReach: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly lineProps: OverviewCardLineProps | null;
}): ReactNode {
  const { client, lineProps } = props;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Moving ${props.hostName} to ${props.destinationLabel}`}</DialogTitle>
      </DialogHeader>
      <p
        role="status"
        className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-warning-foreground"
        data-testid="move-progress-dialog-stopped"
      >
        {props.text}
      </p>
      <CantReachLine text={props.cantReach} />
      <DialogDescription>
        {props.stillOnOwnSettings
          ? "This computer is still on its own settings. Retry applies nothing twice."
          : "Retry applies nothing twice."}
      </DialogDescription>
      <DialogFooter>
        {lineProps === null ? null : (
          <MoveExportDiagnosticsButton {...lineProps} />
        )}
        <MoveProgressDialogClose />
        {client === null ? null : (
          <MoveRetryButton
            client={client}
            hostId={props.hostId}
            variant="default"
          />
        )}
      </DialogFooter>
    </>
  );
}

function MoveProgressDialogClose(): ReactNode {
  return (
    <DialogClose asChild>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="move-progress-dialog-close"
      >
        Close
      </Button>
    </DialogClose>
  );
}
