import { isRpcRequestTimeout } from "../../../shared/host-transport/rpc-request-timeout";
import { HostRpcError } from "../../../shared/host-transport/host-messenger";
import { hostRefusalOf } from "../../../shared/host-transport/host-door-state";

const HOST_NOT_YET_BOUND_MS = 5_000;
const HOST_NOT_YET_RETRY_WAIT_MS = 500;

export function isHostNotYet(error: unknown): boolean {
  if (!(error instanceof HostRpcError)) return false;
  const refusal = hostRefusalOf(error);
  return refusal?.retryable === true && !isRpcRequestTimeout(refusal);
}

/**
 * Retry only while the caller recognizes a temporary readiness refusal.
 * Recheck the deadline after the delay because the timer can run late.
 */
export async function retryWhileHostNotYet<Result>(
  call: () => Promise<Result>,
  notYet: (error: unknown) => boolean,
): Promise<Result> {
  const deadline = Date.now() + HOST_NOT_YET_BOUND_MS;
  for (;;) {
    try {
      return await call();
    } catch (error) {
      const delay = HOST_NOT_YET_RETRY_WAIT_MS;
      if (!notYet(error) || Date.now() + delay >= deadline) throw error;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
      if (Date.now() >= deadline) throw error;
    }
  }
}
