import { useMemo, useRef, useState } from "react";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { reopenHostConnectionNow } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isMachineHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  HOST_DOOR_STATE_POLICY,
  type HostDoorState,
} from "@traycer-clients/shared/host-transport/host-door-state";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { hostTransportKey } from "@/lib/host/transport-key";
import { appLogger } from "@/lib/logger";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  hostDoorStateFor,
  useHostDoorState,
} from "@/stores/host/host-door-state-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  CHAT_LOAD_DEADLINE_MS,
  type ChatOriginalComputerRetry,
  type ChatOriginalComputerRetryAttempt,
} from "./chat-pre-content";

function ownerCanRetry(
  entry: HostDirectoryEntry | null,
  lease: HostLeaseSnapshot | undefined | null,
  door: HostDoorState | null,
): boolean {
  return (
    entry !== null &&
    isMachineHostDirectoryEntry(entry) &&
    !hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION) &&
    (lease?.status !== "dead" || lease.dead.reason === "offline") &&
    (door === null || HOST_DOOR_STATE_POLICY[door.kind].retry !== "none")
  );
}

interface OwnerRetryScope {
  readonly hostId: string | null;
  readonly attempt: ChatOriginalComputerRetryAttempt | null;
}

/** Keep the guard across the pool handle arriving, until this route ends. */
export function useChatOriginalComputerRetryAction(
  hostId: string,
  retryProbe: (() => void) | null,
): ChatOriginalComputerRetry | null {
  const target = retryProbe === null ? null : hostId;
  const [scope, setScope] = useState<OwnerRetryScope>({
    hostId: target,
    attempt: null,
  });
  if (scope.hostId !== target) setScope({ hostId: target, attempt: null });
  return useMemo<ChatOriginalComputerRetry | null>(() => {
    if (retryProbe === null) return null;
    return {
      hostId,
      retryProbe,
      attempt: scope.hostId === hostId ? scope.attempt : null,
      setAttempt: (attempt) => setScope({ hostId, attempt }),
    };
  }, [hostId, retryProbe, scope]);
}

/** Prod the named peer while the existing owner probe retains control of chat admission. */
export function useChatOriginalComputerRetry(
  action: ChatOriginalComputerRetry,
): { readonly retry: () => void; readonly pending: boolean } | null {
  const { hostId, retryProbe, attempt, setAttempt } = action;
  const entry = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  const door = useHostDoorState(hostId);
  const binding = useHostBinding();
  const directory = binding?.directory ?? null;
  const viewer = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.profile?.userId ?? null)
      : null,
  );
  const synchronousAttempt = useRef<ChatOriginalComputerRetryAttempt | null>(
    null,
  );
  const currentAttempt = attempt?.viewer === viewer ? attempt : null;
  const expired = useDeadlineReached(currentAttempt?.deadline ?? null);
  if (
    directory === null ||
    viewer === null ||
    !ownerCanRetry(entry, lease, door)
  ) {
    return null;
  }

  const contactColdOwner = (liveEntry: HostDirectoryEntry | null): void => {
    const client = resolveNamedHostClient(binding, hostId);
    const readiness = readHostReadiness(client);
    if (
      client !== null &&
      readiness.canExecute &&
      readiness.hostId === hostId &&
      readiness.requestContextUserId === viewer &&
      hostTransportKey(liveEntry) !== null
    ) {
      // The addressed read can establish a cold connection before admission.
      void client.request("host.status", {}).catch(() => undefined);
    } else {
      void directory.refresh().catch(() => {
        appLogger.warn("[chat] Original computer directory refresh failed", {
          hostId,
        });
      });
    }
  };

  const retry = (): void => {
    const auth = useAuthStore.getState();
    const liveEntry = directory.findById(hostId);
    const liveLease = useSelectionAuthorityStore
      .getState()
      .leases.find((item) => item.hostId === hostId);
    if (
      !authorizesCloudCapability(auth.status) ||
      auth.profile?.userId !== viewer ||
      !ownerCanRetry(liveEntry, liveLease, hostDoorStateFor(hostId))
    ) {
      return;
    }
    const now = Date.now();
    const previous = synchronousAttempt.current ?? currentAttempt;
    if (previous?.viewer === viewer && previous.deadline > now) {
      return;
    }
    const next = { viewer, deadline: now + CHAT_LOAD_DEADLINE_MS };
    synchronousAttempt.current = next;
    setAttempt(next);
    redialHostForRetry(hostId);
    reopenHostConnectionNow(hostId);
    try {
      retryProbe();
    } catch (cause) {
      synchronousAttempt.current = null;
      setAttempt(null);
      appLogger.error(
        "[chat] Original computer retry failed",
        { hostId },
        cause,
      );
    }
    if (liveLease?.status !== "ready") contactColdOwner(liveEntry);
  };

  return { retry, pending: currentAttempt !== null && !expired };
}
