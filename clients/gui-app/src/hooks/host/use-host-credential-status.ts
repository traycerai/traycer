import {
  processReleasedHosts,
  opensReleasedWayOnThisMachine,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { readHostSignIn } from "@traycer-clients/shared/host-transport/host-sign-in";
import {
  currentCredentialReport,
  useHostCredentialStatusStore,
} from "@/stores/host/host-credential-status-store";
import { useReactiveLocalHostEntry } from "./use-reactive-local-host-entry";

export function useHostCredentialStatus(hostId: string | null) {
  return useHostCredentialStatusStore(
    (state) => currentCredentialReport(state, hostId)?.state ?? null,
  );
}

export function useHostNeedsSignIn(hostId: string | null): boolean {
  const local = useReactiveLocalHostEntry();
  const userId = useAuthStore(accountUserId);
  const stopped = useHostCredentialStatusStore((state) => state.stopped);
  const report = useHostCredentialStatusStore((state) =>
    currentCredentialReport(state, hostId),
  );
  return (
    local !== null &&
    local.hostId === hostId &&
    userId !== null &&
    ((stopped?.hostId === hostId && processReleasedHosts.isCurrent(stopped)) ||
      (opensReleasedWayOnThisMachine(local, userId) &&
        report !== undefined &&
        report.connection !== null &&
        readHostSignIn(report.state, report.connection.canProvision) === false))
  );
}

/** This computer's own lost sign-in, whoever serves the task on screen. */
export function useThisComputerNeedsSignIn(): boolean {
  const local = useReactiveLocalHostEntry();
  return useHostNeedsSignIn(local?.hostId ?? null);
}
