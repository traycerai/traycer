import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostRpcRouteOf } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useServedByCloud } from "@/lib/host/serving-decision";

/**
 * Whether a call of `method` through a requester naming `requesterHostId`
 * needs a computer this app cannot reach. Reads of a computer method or a
 * task's cloud chat list settle on `E_COMPUTER_NEEDED` before sending when
 * the requester names the cloud, or names no host while the cloud serves.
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
  // The pool serves only the viewer's drafts directory under this method.
  // A task read must still settle locally, including in a batch.
  if (
    route !== "target-host" &&
    route !== "sender-host" &&
    method !== "epic.listCloudChats"
  )
    return false;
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
