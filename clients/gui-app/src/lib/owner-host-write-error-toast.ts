import {
  HostRequestAbortedError,
  HostTransportFailureError,
  mayHaveReachedHost,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostOfFailedCall } from "@traycer-clients/shared/host-transport/host-failure-peer";
import { toast } from "sonner";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import {
  PoolReplacementAbandonedWriteError,
  poolReplacementWriteFailureDetail,
} from "@/lib/local-epic-write-outcome";
import {
  isHostTransportFailure,
  isSilentHostError,
  toastFromHostError,
  toastFromHostRefusalsInBatch,
} from "@/lib/host-error-toast";
import {
  nextBatchResultToastId,
  toastHostUnknownOutcome,
  toastIndeterminateHostWrite,
} from "@/lib/host/host-write-notice";
import { readSelectionFleetSnapshot } from "@/lib/host/owner-gone-write-routing";
import { isSandboxSleeping } from "@/lib/sandboxes/sandbox-host-away";
export { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";

/**
 * One id for every attempt, so a person who retries a few times against a host
 * that cannot be reached reads a single line rather than a stack of them.
 */
const OWNER_HOST_UNREACHABLE_TOAST_ID = "owner-host-unreachable-notice";
const OWNER_SANDBOX_ASLEEP_TOAST_ID = "owner-sandbox-asleep-notice";

export const OWNER_HOST_UNREACHABLE_NOTICE =
  "Traycer can't reach that host right now, so nothing on it was changed. Try again once it is reachable.";

export const OWNER_SANDBOX_ASLEEP_NOTICE =
  "That sandbox is asleep, so nothing on it was changed. Wake the sandbox first, then try again.";

const OWNER_SANDBOX_ASLEEP_BATCH_HOSTS_NOTICE =
  "Those sandboxes are asleep, so nothing on them was changed. Wake them first, then try again.";

const OWNER_HOST_UNREACHABLE_BATCH_ONE_HOST_NOTICE =
  "Traycer can't reach the host these agents run on, so nothing on it was changed. Try again once it is reachable.";

const OWNER_HOST_UNREACHABLE_BATCH_HOSTS_NOTICE =
  "Traycer can't reach the hosts these agents run on, so nothing on them was changed. Try again once they are reachable.";

export interface OwnerHostWriteTarget {
  readonly ownerHostId: string | null;
  readonly servingHostId: string | null;
}

const UNTARGETED_OWNER_HOST_WRITE: OwnerHostWriteTarget = {
  ownerHostId: null,
  servingHostId: null,
};

function isPreDispatchUnavailableFailure(error: HostRpcError): boolean {
  return (
    !(error instanceof HostRequestAbortedError) &&
    !mayHaveReachedHost(error) &&
    (error.code === "E_COMPUTER_NEEDED" ||
      error.requestId === "client-unavailable" ||
      error.requestId === "client-preflight")
  );
}

function effectiveServingHostId(
  error: HostRpcError,
  target: OwnerHostWriteTarget,
): string | null {
  return target.servingHostId ?? hostOfFailedCall(error);
}

function isDirectOwnerWriteFailure(
  error: HostRpcError,
  target: OwnerHostWriteTarget,
): boolean {
  const servingHostId = effectiveServingHostId(error, target);
  return (
    target.ownerHostId !== null &&
    servingHostId === target.ownerHostId &&
    (isOwnerHostUnreachableFailure(error) ||
      isPreDispatchUnavailableFailure(error))
  );
}

function isStandInMissingOwnerRecord(
  error: HostRpcError,
  target: OwnerHostWriteTarget,
): boolean {
  const servingHostId = effectiveServingHostId(error, target);
  return (
    target.ownerHostId !== null &&
    servingHostId !== null &&
    servingHostId !== target.ownerHostId &&
    !isHostTransportFailure(error) &&
    error.code === "RPC_ERROR" &&
    error.message.startsWith("RECORD_NOT_FOUND:")
  );
}

/**
 * Whether `error` failed because `target.ownerHostId` is a sleeping sandbox:
 * either a direct write could not reach or dispatch to the sleeping sandbox
 * itself, or a stand-in computer had no cloud record it could write on the
 * sleeping sandbox's behalf. A stand-in connection failure belongs to that
 * awake computer and keeps the ordinary unreachable notice.
 */
export function isSleepingSandboxWriteFailure(
  error: HostRpcError,
  target: OwnerHostWriteTarget,
): boolean {
  if (!isSandboxSleeping(target.ownerHostId, readSelectionFleetSnapshot())) {
    return false;
  }
  return (
    isDirectOwnerWriteFailure(error, target) ||
    isStandInMissingOwnerRecord(error, target)
  );
}

export function toastOwnerSandboxAsleep(): void {
  toast.message(OWNER_SANDBOX_ASLEEP_NOTICE, {
    id: OWNER_SANDBOX_ASLEEP_TOAST_ID,
  });
}

/**
 * Whether this failure proves the request never reached the host.
 *
 * A transport failure with no `fatalDetails` that {@link mayHaveReachedHost}
 * answers false for never left the app - the session was not ready or was
 * closed, the host was detached from the relay, the dial failed - which is the
 * guarantee that makes "nothing on it was changed" true. It says nothing about
 * WHY the host could not be reached (it may be off, or this machine's network
 * or the relay may be what is down), so the notice names only the symptom. A
 * failure carrying `fatalDetails` is a verdict or the host's own attestation
 * that it WAS reached, and an abort is the caller's own cancellation.
 */
export function isOwnerHostUnreachableFailure(error: HostRpcError): boolean {
  return (
    error instanceof HostTransportFailureError &&
    !(error instanceof HostRequestAbortedError) &&
    error.fatalDetails === null &&
    !mayHaveReachedHost(error)
  );
}

/**
 * The error toast for a write that has to run on the host that owns the record
 * (archive or delete an agent, delete a Task): when the request never reached
 * that host, say so and say nothing on it changed.
 *
 * A write whose outcome is unknown - its answer was lost, or it was aborted
 * after it was sent - says so under its own id (row 3 of the spec in
 * traycerai/traycer#2546). The ordinary toast says nothing for an abort, which
 * is right only when the request never left.
 *
 * Every other failure keeps the ordinary toast. This changes the wording only;
 * where the write is sent is unchanged.
 */
export function toastFromOwnerHostWriteError(
  error: HostRpcError,
  fallback: string,
): void {
  toastFromTargetedOwnerHostWriteError(
    error,
    fallback,
    UNTARGETED_OWNER_HOST_WRITE,
  );
}

export function toastFromTargetedOwnerHostWriteError(
  error: HostRpcError,
  fallback: string,
  target: OwnerHostWriteTarget,
): void {
  // Its press's sign-in ended: said only where that press's notice shows.
  if (error instanceof SettingsSaveSignInEndedError) {
    toastFromHostError(error, fallback);
    return;
  }
  if (mayHaveReachedHost(error)) {
    toastIndeterminateHostWrite();
    return;
  }
  if (isSleepingSandboxWriteFailure(error, target)) {
    toastOwnerSandboxAsleep();
    return;
  }
  if (isOwnerHostUnreachableFailure(error)) {
    toast.message(OWNER_HOST_UNREACHABLE_NOTICE, {
      id: OWNER_HOST_UNREACHABLE_TOAST_ID,
    });
    return;
  }
  toastFromHostError(error, fallback);
}

/**
 * One write of a batch: what it wrote (an agent on its owning host, or an
 * artifact on the Task's host), the host it was sent to, how many SELECTED
 * rows it stands for, and its failure if any.
 *
 * `selectedRows` is 1 for an agent. An artifact delete cascades to its
 * subtree, so a selection holding an artifact and artifacts under it sends
 * one delete for all of them; that write stands for every selected row it
 * covers, and the notice counts them all as deleted or not deleted with it.
 */
export interface OwnerHostBatchWriteOutcome {
  readonly kind: "agent" | "artifact";
  readonly hostId: string | null;
  readonly servingHostId?: string | null;
  readonly selectedRows: number;
  readonly error: HostRpcError | PoolReplacementAbandonedWriteError | null;
}

/** What a batch's notice says, in the words of the write it ran. */
export interface OwnerHostBatchWriteCopy {
  /** The failure of a batch with one write in it, e.g. "Couldn't archive agent." */
  readonly single: string;
  /** Some selected rows were changed and the rest were not. */
  readonly partial: (applied: number, failed: number) => string;
  /** No selected row was changed, for more than one reason. */
  readonly none: (attempted: number) => string;
  /** At least one write may or may not have applied. */
  readonly unconfirmed: (attempted: number) => string;
}

/**
 * Whether a failure is left out of the batch's notice: a write cancelled
 * before it was sent, or one the app is quietly re-authorizing. A cancel
 * after the send is NOT left out - the host may have run it.
 */
function isLeftOutOfBatch(error: HostRpcError): boolean {
  return isSilentHostError(error) && !mayHaveReachedHost(error);
}

function selectedRowsOf(
  outcomes: readonly OwnerHostBatchWriteOutcome[],
): number {
  return outcomes.reduce((sum, outcome) => sum + outcome.selectedRows, 0);
}

/**
 * The one notice for a batch of writes (archive or delete several agents, or
 * delete a selection of agents and artifacts), whose members raise none of
 * their own. Each row below is a row of the spec in traycerai/traycer#2546.
 *
 *  - Left out first: a write cancelled before it was sent, or one being
 *    re-authorized, says nothing and counts for nothing.
 *  - One counted write reads like the single write it is; if its outcome is
 *    unknown (a lost answer, a keyed retry failure, or an abort after its
 *    send), it says its answer never came back.
 *  - A write that may have applied makes the result unknown: the notice says
 *    so, always, followed by the advice of any refusals.
 *  - "Nothing on it was changed" holds only for a batch of agents in which
 *    every write never reached its host.
 *  - Otherwise the counts of selected rows, followed by every distinct piece
 *    of refusal advice (`toastFromHostRefusalsInBatch`).
 */
export function toastFromOwnerHostBatchWriteFailures(
  outcomes: readonly OwnerHostBatchWriteOutcome[],
  copy: OwnerHostBatchWriteCopy,
): void {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
    outcomes,
    { beforeDispatch: 0, afterDispatch: 0 },
    copy,
  );
}

interface UnconfirmedBatchWriteRows {
  readonly beforeDispatch: number;
  readonly afterDispatch: number;
  /** Count selected rows even for one request, and report unconfirmed-only results. */
  readonly reportBySelectedRow?: boolean;
}

/**
 * Report definite failures alongside rows whose write was skipped or whose
 * outcome is still unknown. The caller owns any neutral per-write notice.
 */
export function toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
  outcomes: readonly OwnerHostBatchWriteOutcome[],
  unconfirmed: UnconfirmedBatchWriteRows,
  copy: OwnerHostBatchWriteCopy,
): void {
  const unconfirmedRows =
    unconfirmed.beforeDispatch + unconfirmed.afterDispatch;
  const counted = outcomes.filter(
    ({ error }) =>
      error === null ||
      error instanceof PoolReplacementAbandonedWriteError ||
      !isLeftOutOfBatch(error),
  );
  const failed = counted.filter((outcome) => outcome.error !== null);
  if (failed.length === 0) {
    toastUnconfirmedBatchWithoutRefusals(
      counted,
      unconfirmedRows,
      copy,
      unconfirmed.reportBySelectedRow === true,
    );
    return;
  }
  const errors = failed.flatMap(({ error }) => (error === null ? [] : [error]));
  const toastId = nextBatchResultToastId();
  const attempted = selectedRowsOf(counted) + unconfirmedRows;
  const singleCount =
    unconfirmed.reportBySelectedRow === true ? attempted : counted.length;
  if (singleCount === 1 && unconfirmedRows === 0) {
    toastSingleBatchFailure(failed[0], errors[0], copy.single, toastId);
    return;
  }
  const failures = errors.filter(
    (error): error is HostRpcError =>
      !(error instanceof PoolReplacementAbandonedWriteError),
  );
  const hasLocalFailure = errors.length > failures.length;
  const toastOptions = hasLocalFailure
    ? {
        id: toastId,
        description: poolReplacementWriteFailureDetail() ?? undefined,
      }
    : { id: toastId };
  const allFailuresWereUnreachable =
    !hasLocalFailure && failures.every(isOwnerHostUnreachableFailure);
  const refusals = failures.filter(
    (failure) => !isHostTransportFailure(failure),
  );
  if (unconfirmedRows > 0 || failures.some(mayHaveReachedHost)) {
    const lead = unconfirmedBatchSummary(
      { attempted, unconfirmed, allFailuresWereUnreachable, counted, failures },
      copy,
    );
    if (refusals.length > 0) {
      toastFromHostRefusalsInBatch(refusals, copy.single, lead, toastId);
      return;
    }
    toast.error(lead, toastOptions);
    return;
  }
  const notChanged = selectedRowsOf(failed);
  const applied = attempted - notChanged;
  const untouchedNotice = untouchedAgentBatchNotice({
    applied,
    hasLocalFailure,
    allFailuresWereUnreachable,
    counted,
    failed,
  });
  if (untouchedNotice !== null) {
    toast.message(untouchedNotice, { id: toastId });
    return;
  }
  const summary =
    applied === 0 ? copy.none(attempted) : copy.partial(applied, notChanged);
  if (refusals.length > 0) {
    toastFromHostRefusalsInBatch(refusals, copy.single, summary, toastId);
    return;
  }
  toast.error(summary, toastOptions);
}

function untouchedAgentBatchNotice(input: {
  readonly applied: number;
  readonly hasLocalFailure: boolean;
  readonly allFailuresWereUnreachable: boolean;
  readonly counted: readonly OwnerHostBatchWriteOutcome[];
  readonly failed: readonly OwnerHostBatchWriteOutcome[];
}): string | null {
  if (
    input.applied !== 0 ||
    input.hasLocalFailure ||
    !input.counted.every((outcome) => outcome.kind === "agent")
  ) {
    return null;
  }
  const hostIds = input.counted.map((outcome) => outcome.hostId);
  if (input.failed.every(isSleepingSandboxBatchOutcome)) {
    return ownerSandboxesAsleepBatchNotice(hostIds);
  }
  return input.allFailuresWereUnreachable
    ? ownerHostsUnreachableBatchNotice(hostIds)
    : null;
}

function isSleepingSandboxBatchOutcome(
  outcome: OwnerHostBatchWriteOutcome,
): boolean {
  const { error } = outcome;
  return (
    error !== null &&
    !(error instanceof PoolReplacementAbandonedWriteError) &&
    isSleepingSandboxWriteFailure(error, {
      ownerHostId: outcome.hostId,
      servingHostId: outcome.servingHostId ?? null,
    })
  );
}

function toastUnconfirmedBatchWithoutRefusals(
  counted: readonly OwnerHostBatchWriteOutcome[],
  unconfirmedRows: number,
  copy: OwnerHostBatchWriteCopy,
  requested: boolean,
): void {
  if (!requested || unconfirmedRows === 0) return;
  toast.error(copy.unconfirmed(selectedRowsOf(counted) + unconfirmedRows), {
    id: nextBatchResultToastId(),
  });
}

function unconfirmedBatchSummary(
  batch: {
    readonly attempted: number;
    readonly unconfirmed: UnconfirmedBatchWriteRows;
    readonly allFailuresWereUnreachable: boolean;
    readonly counted: readonly OwnerHostBatchWriteOutcome[];
    readonly failures: readonly HostRpcError[];
  },
  copy: OwnerHostBatchWriteCopy,
): string {
  const {
    attempted,
    unconfirmed,
    allFailuresWereUnreachable,
    counted,
    failures,
  } = batch;
  const lead = copy.unconfirmed(attempted);
  if (
    unconfirmed.beforeDispatch === 0 ||
    unconfirmed.afterDispatch !== 0 ||
    !allFailuresWereUnreachable
  ) {
    return lead;
  }
  const unreachable = unreachableNoticeOfCounted(counted, failures);
  return unreachable === null ? lead : `${lead} ${unreachable}`;
}

function toastSingleBatchFailure(
  outcome: OwnerHostBatchWriteOutcome,
  error: HostRpcError | PoolReplacementAbandonedWriteError,
  copy: string,
  toastId: string,
): void {
  if (error instanceof PoolReplacementAbandonedWriteError) {
    toast.error(copy, {
      id: toastId,
      description: poolReplacementWriteFailureDetail() ?? undefined,
    });
  } else if (mayHaveReachedHost(error)) {
    toastHostUnknownOutcome(toastId);
  } else {
    toastFromTargetedOwnerHostWriteError(error, copy, {
      ownerHostId: outcome.hostId,
      servingHostId: outcome.servingHostId ?? null,
    });
  }
}

function ownerSandboxesAsleepBatchNotice(
  ownerHostIds: readonly (string | null)[],
): string {
  return new Set(ownerHostIds).size === 1
    ? OWNER_SANDBOX_ASLEEP_NOTICE
    : OWNER_SANDBOX_ASLEEP_BATCH_HOSTS_NOTICE;
}

/**
 * The notice for a batch write in which every request failed with
 * `isOwnerHostUnreachableFailure`. A batch can span agents on several hosts, so
 * the copy is singular only when one host owns them all.
 */
function ownerHostsUnreachableBatchNotice(
  ownerHostIds: readonly (string | null)[],
): string {
  return new Set(ownerHostIds).size === 1
    ? OWNER_HOST_UNREACHABLE_BATCH_ONE_HOST_NOTICE
    : OWNER_HOST_UNREACHABLE_BATCH_HOSTS_NOTICE;
}

/**
 * The reachability line the counted rows give when no unconfirmed row is
 * beside them, or `null` when they give none: one write that never reached its
 * host, or a batch of agents in which every write never reached its host.
 * Only those cases, so "nothing on it was changed" is never said beside a
 * write that applied.
 */
function unreachableNoticeOfCounted(
  counted: readonly OwnerHostBatchWriteOutcome[],
  failures: readonly HostRpcError[],
): string | null {
  if (counted.length === 1) return OWNER_HOST_UNREACHABLE_NOTICE;
  if (
    failures.length !== counted.length ||
    !counted.every((outcome) => outcome.kind === "agent")
  ) {
    return null;
  }
  return ownerHostsUnreachableBatchNotice(
    counted.map((outcome) => outcome.hostId),
  );
}
