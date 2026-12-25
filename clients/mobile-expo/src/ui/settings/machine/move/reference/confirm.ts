import {
  OnePlanMoveAcceptanceAmbiguousError,
  OnePlanMovePlacedElsewhereError,
  OnePlanMovePlanStaleError,
  readOnePlanMovePlan,
  readOnePlanMoveVerdict,
  recordOnePlanMoveAcceptance,
  type OnePlanMovePlan,
  type OnePlanMoveTarget,
} from "@traycer-clients/shared/environment/one-plan-move";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  HostRpcError,
  mayHaveReachedHost,
  type RequestOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { rpc, type Remote } from "../../../controls";
import type { Answer } from "../../hosts/live";
import type { MoveDirection } from "./routes";

type ExecuteRequest = RequestOfMethod<
  HostRpcRegistry,
  "environment.move.execute"
>;
export type ProfileMode = NonNullable<ExecuteRequest["profileMode"]> | null;
export type ProfileSignIns = NonNullable<ExecuteRequest["profileSignIns"]>;
type ExecuteAnswer = Answer<"environment.move.execute">;
export type ProfileResults = NonNullable<ExecuteAnswer["profileResults"]>;
export type StaleSignIns = NonNullable<ExecuteAnswer["staleSignIns"]>;

export interface MoveReading {
  readonly plan: OnePlanMovePlan;
  readonly target: OnePlanMoveTarget;
}

/** `remote` is null for a move of the account's stored settings. */
export async function readMovePlan(input: {
  readonly cloud: EnvironmentCloud;
  readonly remote: Remote | null;
  readonly hostId: string;
  readonly direction: MoveDirection;
  readonly targetTeamId: string | null;
}): Promise<MoveReading> {
  const { cloud, remote, hostId, direction, targetTeamId } = input;
  const target: OnePlanMoveTarget = {
    direction,
    targetEnvironmentId: null,
    targetTeamId,
    sourceSnapshot:
      remote === null
        ? null
        : await rpc(remote, "host.effectiveSettings.read", {}),
    isThisHost: false,
  };
  return { plan: await readOnePlanMovePlan(cloud, hostId, target), target };
}

export function planFailureMessage(error: unknown): string {
  if (error instanceof OnePlanMovePlanStaleError)
    return SETTINGS_REFUSED_MESSAGE;
  return error instanceof Error && error.message.length > 0
    ? error.message
    : "Could not read what this move changes.";
}

export type MoveOutcome =
  | { readonly kind: "completed"; readonly profileResults: ProfileResults }
  | {
      readonly kind: "lost";
      readonly acceptanceId: string;
      readonly commitGeneration: number;
      readonly commitKnown: boolean;
    }
  | { readonly kind: "stale" }
  /** `reread`: nobody knows whether the claim went through, so always look. */
  | { readonly kind: "placed"; readonly reread: boolean }
  | { readonly kind: "sign_ins_stale"; readonly staleSignIns: StaleSignIns }
  | { readonly kind: "conflict" };

export interface MoveConfirm {
  readonly cloud: EnvironmentCloud;
  readonly remote: Remote | null;
  readonly hostId: string;
  readonly hostVersion: string;
  readonly reading: MoveReading;
  readonly sourceEnvironmentId: string | null;
  readonly profileMode: ProfileMode;
  readonly profileSignIns: ProfileSignIns;
  readonly isCurrent: () => boolean;
  /** Runs right before the computer is told; false stops the move. */
  readonly onDispatch: (acceptanceId: string) => boolean;
}

const COMMITTED_CONFLICT_REASONS: ReadonlySet<string> = new Set([
  "owed",
  "not_followed",
]);

export async function confirmMove(confirm: MoveConfirm): Promise<MoveOutcome> {
  const { cloud, hostId, reading } = confirm;
  const { plan, target } = reading;
  const current = () => confirm.isCurrent() && cloud.onOriginSignIn();
  if (!current()) return { kind: "stale" };
  const claim = target.sourceSnapshot === null;
  let acceptanceId: string;
  try {
    const acceptance = await recordOnePlanMoveAcceptance(cloud, hostId, {
      target,
      plan,
      attemptId: globalThis.crypto.randomUUID(),
      hostVersion: confirm.hostVersion,
      profileMode: confirm.profileMode,
      commitNow: claim,
    });
    acceptanceId = acceptance.acceptanceId;
  } catch (error) {
    if (error instanceof OnePlanMovePlanStaleError) return { kind: "stale" };
    if (error instanceof OnePlanMovePlacedElsewhereError)
      return { kind: "placed", reread: false };
    if (claim && error instanceof OnePlanMoveAcceptanceAmbiguousError)
      return settleAmbiguousClaim(confirm, error.acceptanceId);
    throw error;
  }
  if (claim) return { kind: "completed", profileResults: [] };
  if (!current()) return { kind: "stale" };
  return executeOnHost(confirm, acceptanceId);
}

async function settleAmbiguousClaim(
  confirm: MoveConfirm,
  acceptanceId: string | null,
): Promise<MoveOutcome> {
  const { cloud, hostId, reading } = confirm;
  if (acceptanceId !== null) {
    const verdict = await readOnePlanMoveVerdict(cloud, {
      hostId,
      acceptanceId,
      direction: reading.target.direction,
      sourceEnvironmentId: confirm.sourceEnvironmentId,
      targetEnvironmentId: reading.plan.targetEnvironmentId,
      commitGeneration: reading.plan.sharingGeneration + 1,
    }).catch(() => null);
    if (verdict?.kind === "committed")
      return { kind: "completed", profileResults: [] };
  }
  return cloud.onOriginSignIn()
    ? { kind: "placed", reread: true }
    : { kind: "conflict" };
}

async function executeOnHost(
  confirm: MoveConfirm,
  acceptanceId: string,
): Promise<MoveOutcome> {
  const { plan, target } = confirm.reading;
  const { remote } = confirm;
  if (remote === null || remote.signal.aborted) return { kind: "conflict" };
  if (!confirm.onDispatch(acceptanceId)) return { kind: "stale" };
  const committed = plan.sharingGeneration + 1;
  let answer: ExecuteAnswer;
  try {
    answer = await rpc(remote, "environment.move.execute", {
      planId: plan.planId,
      planHash: plan.planHash,
      acceptanceId,
      direction: target.direction,
      targetEnvironmentId: plan.targetEnvironmentId,
      targetTeamId: plan.targetTeamId,
      expectedSourceSnapshotHash: plan.sourceSnapshotHash,
      expectedSharingGeneration: plan.sharingGeneration,
      profileMode: confirm.profileMode,
      profileSignIns: confirm.profileSignIns,
    });
  } catch (error) {
    // `rpc` drops an answer whose connection closed as it came.
    const dropped = remote.signal.aborted && !(error instanceof HostRpcError);
    if (dropped || mayHaveReachedHost(error))
      return {
        kind: "lost",
        acceptanceId,
        commitGeneration: committed,
        commitKnown: false,
      };
    throw error;
  }
  switch (answer.outcome) {
    case "completed":
      return { kind: "completed", profileResults: answer.profileResults ?? [] };
    case "plan_stale":
      return { kind: "stale" };
    case "sign-ins-stale":
      return {
        kind: "sign_ins_stale",
        staleSignIns: answer.staleSignIns ?? [],
      };
    case "conflict":
      return answer.reason !== undefined &&
        COMMITTED_CONFLICT_REASONS.has(answer.reason)
        ? {
            kind: "lost",
            acceptanceId,
            commitGeneration: answer.newSharingGeneration ?? committed,
            commitKnown: true,
          }
        : { kind: "conflict" };
  }
}
