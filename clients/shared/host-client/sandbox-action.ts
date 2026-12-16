import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxWakeReady } from "./sandbox-control";

/**
 * Captured when the action is accepted or its wake is attributed. An absent
 * action means unproved. Only a confirmed legacy action can omit the ID.
 * The owner keeps the original session, observation and attachment lifetimes
 * in current, including any intervening loss while the view was unmounted.
 */
export interface SandboxAction {
  readonly sandboxId: string;
  readonly hostId: string;
  readonly environmentId?: string | null;
  readonly operationId: string | undefined;
  readonly current: () => boolean;
  readonly expired?: () => boolean;
}

/** A later rest on the same host is a different Start or Resume offer.
 * Once a verb has gone out, its progress is governed by the wake identity. */
export function sameSandboxRest(
  target: SandboxSummary,
  row: SandboxSummary,
): boolean {
  return (
    (row.state !== "suspended" && row.state !== "stopped") ||
    (target.state === row.state &&
      target.lastTransitionAt === row.lastTransitionAt &&
      target.wakeOperationId === row.wakeOperationId)
  );
}

/** Recheck synchronously at each handoff and at issue, after any awaited work. */
export function releaseSandboxAction(
  action: SandboxAction | null | undefined,
  row: SandboxSummary | null | undefined,
): boolean {
  if (!action || !row) return false;
  return (
    action.sandboxId === row.id &&
    action.hostId === row.hostId &&
    (action.environmentId === undefined ||
      action.environmentId === row.environmentId) &&
    action.operationId === row.wakeOperationId &&
    row.capacityWait === undefined &&
    row.failureCode !== SANDBOX_CAPACITY_WAIT_CANCELLED &&
    sandboxWakeReady(row, action.operationId) &&
    action.current() &&
    !action.expired?.()
  );
}
