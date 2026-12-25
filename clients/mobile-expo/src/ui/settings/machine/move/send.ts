import { plannedMoveCount } from "@/components/settings/move/one-plan/move-review-model";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import type { Fleet } from "../fleet";
import { refreshAfterMove, type AccountMoves, type PendingMove } from "./moves";
import {
  confirmMove,
  type MoveConfirm,
  type MoveOutcome,
} from "./reference/confirm";
import type { MoveTarget } from "./reference/progress";
import type { MoveDestination } from "./reference/routes";

export interface MoveSend {
  readonly moves: AccountMoves;
  readonly fleet: Fleet;
  readonly signal: AbortSignal;
  readonly confirm: Omit<MoveConfirm, "isCurrent" | "onDispatch">;
  readonly hostName: string;
  readonly destination: MoveDestination;
  readonly destinationLabel: string;
  readonly targetEnvironmentId: string | null;
  /** Runs once the computer is back on its own settings, its answer lost. */
  readonly onLocal: (() => void) | null;
}

export type MoveSent =
  | Exclude<MoveOutcome, { readonly kind: "lost" }>
  | { readonly kind: "lost"; readonly target: MoveTarget }
  | { readonly kind: "failed"; readonly message: string }
  /** This computer has a move already. */
  | { readonly kind: "busy" };

/**
 * Sends one reviewed move and keeps what the account must remember of it. The
 * sheet may close while this runs.
 */
export async function sendMove(send: MoveSend): Promise<MoveSent> {
  const { moves, fleet, confirm, destination } = send;
  const { hostId, reading } = confirm;
  const attempt = moves.begin(hostId);
  if (attempt === null) return { kind: "busy" };
  const current = () => moves.owns(hostId, attempt) && !send.signal.aborted;
  const targetOf = (
    acceptanceId: string,
    generation: number,
    known: boolean,
  ): MoveTarget => ({
    hostId,
    hostName: send.hostName,
    destinationKind: destination.kind,
    destinationLabel: send.destinationLabel,
    targetEnvironmentId: send.targetEnvironmentId,
    commit: { acceptanceId, generation, known },
    movedCount: plannedMoveCount(reading.plan),
  });
  const held: { pending: PendingMove | null } = { pending: null };
  const drop = () => {
    if (held.pending === null) return;
    moves.forget(hostId);
    moves.end(hostId, {
      acceptanceId: held.pending.move.acceptanceId,
      result: "dropped",
    });
  };
  try {
    const outcome = await confirmMove({
      ...confirm,
      isCurrent: current,
      onDispatch(acceptanceId) {
        if (!current()) return false;
        const commitGeneration = reading.plan.sharingGeneration + 1;
        held.pending = {
          move: {
            acceptanceId,
            direction: reading.target.direction,
            sourceEnvironmentId: confirm.sourceEnvironmentId,
            hostId,
            hostName: send.hostName,
            commitGeneration,
            destinationKind: destination.kind,
            targetEnvironmentId: send.targetEnvironmentId,
          },
          target: targetOf(acceptanceId, commitGeneration, false),
          executing: true,
          picked: fleet.picked.get(),
          onLocal: send.onLocal,
        };
        moves.wait(held.pending);
        return true;
      },
    });
    if (outcome.kind === "lost") {
      const { acceptanceId, commitGeneration, commitKnown } = outcome;
      if (!commitKnown && held.pending !== null) {
        if (current()) moves.wait({ ...held.pending, executing: false });
      } else {
        moves.forget(hostId);
        moves.end(hostId, {
          acceptanceId,
          result: { committed: commitGeneration },
        });
        send.onLocal?.();
      }
      void refreshAfterMove(fleet, hostId);
      return {
        kind: "lost",
        target: targetOf(acceptanceId, commitGeneration, commitKnown),
      };
    }
    if (outcome.kind !== "completed") {
      drop();
      return outcome;
    }
    if (held.pending !== null) {
      moves.forget(hostId);
      moves.end(hostId, {
        acceptanceId: held.pending.move.acceptanceId,
        result: "landed",
      });
    }
    void refreshAfterMove(fleet, hostId);
    return outcome;
  } catch (error) {
    drop();
    return {
      kind: "failed",
      message:
        error instanceof Error ? error.message : SETTINGS_REFUSED_MESSAGE,
    };
  } finally {
    moves.finish(hostId, attempt);
  }
}
