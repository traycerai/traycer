import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * The refusal a cloud-capability read raises at DISPATCH when the session no
 * longer holds a verdict. Not a transport failure: `isTransientHostRpcFailure`
 * does not retry it, which is what ends a retry episode already running when
 * the session was demoted.
 */
export function cloudReadRefusedWithoutVerdict(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message:
      "This session no longer holds a cloud verdict, so the cloud read was not sent.",
    requestId: "client-pre-flight",
    method,
    fatalDetails: null,
  });
}

/**
 * Recheck the live verdict at dispatch. `enabled` cannot stop manual
 * refetches or retries already underway, and a same-user demotion can
 * leave the host credential usable.
 */
export function cloudVerdictPreflight(method: string): () => void {
  return () => {
    if (!authorizesCloudCapability(useAuthStore.getState().status)) {
      throw cloudReadRefusedWithoutVerdict(method);
    }
  };
}
