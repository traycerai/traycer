import { CancelledError } from "@tanstack/react-query";
import { weakMapMemoize } from "reselect";
import {
  isHostRequestControlFlowError,
  type HostRequestControlFlowReason,
} from "@traycer-clients/shared/host-client/host-request-coordinator";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";

/**
 * The TanStack cancellation minted for coordinator control flow, carrying
 * the coordinator's reason. TanStack's own `CancelledError` keeps none: its
 * message is the literal "CancelledError", so a caller that logs it cannot
 * tell a waiter it cancelled from an authority it lost.
 */
export class HostControlFlowCancelledError extends CancelledError {
  readonly reason: HostRequestControlFlowReason;

  constructor(reason: HostRequestControlFlowReason) {
    super({ revert: true, silent: true });
    this.reason = reason;
  }
}

/** The coordinator reason a rejection carries, or `null` for any other error. */
export function hostControlFlowReasonOf(
  error: unknown,
): HostRequestControlFlowReason | null {
  return error instanceof HostControlFlowCancelledError ? error.reason : null;
}

/**
 * Normalizes GUI host-RPC query failures while preserving coordinator control
 * flow as TanStack cancellation. This is intentionally GUI-owned: it is the
 * only layer that may depend on both the coordinator error and TanStack.
 */
export async function withHostQueryErrorBoundary<T>(
  method: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await withHostMutationErrorBoundary(method, run);
  } catch (error) {
    if (error instanceof HostBelowMinimumError) {
      throw new CancelledError({ revert: true, silent: true });
    }
    throw error;
  }
}

/** Mutations retain the local floor failure so a press can show its remedy. */
export async function withHostMutationErrorBoundary<T>(
  method: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isHostRequestControlFlowError(error)) {
      throw new HostControlFlowCancelledError(error.reason);
    }
    throw toHostRpcError(error, method);
  }
}

/**
 * A caller's `select` with its throw normalized: the observer stores a select
 * throw as `result.error`, the `HostRpcError`-typed channel the queryFn
 * boundary protects.
 *
 * One function per `select` and method. The observer reruns `select`, and
 * compares its answer with the last one, whenever the function it is handed
 * changes, so a new one each render would do both on every render of every
 * reader.
 */
export const guardedHostSelect = weakMapMemoize(
  <TData, TSelected>(select: (data: TData) => TSelected, method: string) =>
    (data: TData): TSelected => {
      try {
        return select(data);
      } catch (error) {
        throw toHostRpcError(error, method);
      }
    },
);
