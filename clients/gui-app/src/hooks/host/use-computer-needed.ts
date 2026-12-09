import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostRpcRouteOf } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useServedByCloud } from "@/lib/host/serving-decision";

/**
 * Whether a call of `method` through a requester naming `requesterHostId`
 * needs a computer this app cannot reach: the method runs on a computer
 * (`target-host` or `sender-host`), and the requester names Traycer cloud,
 * or names no host while the cloud serves. Dispatch refuses such a call
 * `E_COMPUTER_NEEDED` before anything is sent; a read settles on that answer
 * at once instead of waiting for a computer.
 */
export function useComputerNeededFor(
  requesterHostId: string | null,
  method: string,
): boolean {
  return isComputerNeeded(method, requesterHostId, useServedByCloud());
}

/** {@link useComputerNeededFor} with the cloud verdict already read. */
export function isComputerNeeded(
  method: string,
  requesterHostId: string | null,
  servedByCloud: boolean,
): boolean {
  const route = hostRpcRouteOf(method);
  if (route !== "target-host" && route !== "sender-host") return false;
  return (
    requesterHostId === POOL_HOST_ID ||
    (requesterHostId === null && servedByCloud)
  );
}

/** The refusal a computer-needed read settles on, as dispatch would give it. */
export function computerNeededError(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_COMPUTER_NEEDED",
    requestId: "computer-needed",
    method,
    message: "This needs one of your computers",
    fatalDetails: null,
  });
}
