import { RPC_REQUEST_TIMEOUT_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import { HostRpcError } from "../../../shared/host-transport/host-messenger";
import { hostRefusalOf } from "../../../shared/host-transport/host-door-state";

const HOST_NOT_YET_BOUND_MS = 5_000;
const HOST_NOT_YET_RETRY_WAIT_MS = 500;

export function isHostNotYet(error: unknown): boolean {
  if (!(error instanceof HostRpcError)) return false;
  const refusal = hostRefusalOf(error);
  return (
    refusal?.retryable === true &&
    refusal.code !== RPC_REQUEST_TIMEOUT_FATAL_CODE
  );
}

/** Schedule another probe only while the host answers that it is not ready. */
export async function retryWhileHostNotYet<Result>(
  call: () => Promise<Result>,
): Promise<Result> {
  const deadline = Date.now() + HOST_NOT_YET_BOUND_MS;
  for (;;) {
    try {
      return await call();
    } catch (error) {
      const delay = HOST_NOT_YET_RETRY_WAIT_MS;
      if (!isHostNotYet(error) || Date.now() + delay >= deadline) throw error;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
      if (Date.now() >= deadline) throw error;
    }
  }
}
