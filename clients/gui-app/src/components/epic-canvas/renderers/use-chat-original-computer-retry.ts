import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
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
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { hostTransportKey } from "@/lib/host/transport-key";
import { appLogger } from "@/lib/logger";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  clearChatOwnerRetry,
  evictChatOwnerRetry,
  readChatOwnerRetry,
  recordChatOwnerRetry,
  subscribeChatOwnerRetry,
  type ChatOwnerRetryAttempt,
  type ChatOwnerRetryScope,
  type ChatTileWaitIdentity,
} from "@/stores/chats/chat-tile-load-waits";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  hostDoorStateFor,
  useHostDoorState,
} from "@/stores/host/host-door-state-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  CHAT_LOAD_DEADLINE_MS,
  type ChatOriginalComputerRetry,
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

export function useChatOriginalComputerRetryAction(
  identity: ChatTileWaitIdentity,
  ownerUserId: string | undefined,
  retryProbe: (() => void) | null,
): ChatOriginalComputerRetry | null {
  const { hostId, instanceId, epicId, chatId } = identity;
  useEffect(() => {
    if (ownerUserId === undefined) return;
    return () => {
      // Hosted bodies can disappear while their canvas occurrence is live.
      // A standalone renderer has no such lifetime to own the attempt.
      const canvases = useEpicCanvasStore.getState().canvasByTabId;
      const retained = Object.values(canvases).some(
        (canvas) => canvas?.tilesByInstanceId[instanceId] !== undefined,
      );
      if (!retained) evictChatOwnerRetry(instanceId);
    };
  }, [instanceId, ownerUserId]);
  return useMemo(
    () =>
      ownerUserId === undefined || retryProbe === null
        ? null
        : { hostId, instanceId, epicId, chatId, ownerUserId, retryProbe },
    [hostId, instanceId, epicId, chatId, ownerUserId, retryProbe],
  );
}

function readEligibleOwner(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  hostId: string,
  viewer: string,
): {
  readonly entry: HostDirectoryEntry | null;
  readonly ready: boolean;
} | null {
  const auth = useAuthStore.getState();
  const entry = binding.directory.findById(hostId);
  const lease = useSelectionAuthorityStore
    .getState()
    .leases.find((item) => item.hostId === hostId);
  return authorizesCloudCapability(auth.status) &&
    auth.profile?.userId === viewer &&
    ownerCanRetry(entry, lease, hostDoorStateFor(hostId))
    ? { entry, ready: lease?.status === "ready" }
    : null;
}

/** Returns false when refreshing the directory may give this attempt an endpoint. */
function contactColdOwner(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  scope: ChatOwnerRetryScope,
  attempt: ChatOwnerRetryAttempt,
): boolean {
  const { hostId } = scope;
  const { viewer, deadline } = attempt;
  if (deadline <= Date.now() || readChatOwnerRetry(scope, viewer) !== attempt) {
    return true;
  }
  const peer = readEligibleOwner(binding, hostId, viewer);
  if (peer === null || peer.ready) return true;

  const client = resolveNamedHostClient(binding, hostId);
  const readiness = readHostReadiness(client);
  if (
    client === null ||
    !readiness.canExecute ||
    readiness.hostId !== hostId ||
    readiness.requestContextUserId !== viewer ||
    hostTransportKey(peer.entry) === null
  ) {
    return false;
  }
  // The addressed read can establish a cold connection before chat admission.
  void client.request("host.status", {}).catch(() => undefined);
  return true;
}

/** Prod the named peer while the existing owner probe retains control of chat admission. */
export function useChatOriginalComputerRetry(
  action: ChatOriginalComputerRetry,
): { readonly retry: () => void; readonly pending: boolean } | null {
  const { hostId, instanceId, retryProbe } = action;
  const entry = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  const door = useHostDoorState(hostId);
  const binding = useHostBinding();
  const viewer = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.profile?.userId ?? null)
      : null,
  );
  const subscribe = useCallback(
    (listener: () => void) => subscribeChatOwnerRetry(instanceId, listener),
    [instanceId],
  );
  const currentAttempt = useSyncExternalStore(
    subscribe,
    () => readChatOwnerRetry(action, viewer),
    () => null,
  );
  const expired = useDeadlineReached(currentAttempt?.deadline ?? null);
  if (
    binding === null ||
    viewer === null ||
    !ownerCanRetry(entry, lease, door)
  ) {
    return null;
  }

  const retry = (): void => {
    if (readEligibleOwner(binding, hostId, viewer) === null) return;
    const now = Date.now();
    const previous = readChatOwnerRetry(action, viewer);
    if (previous !== null && previous.deadline > now) return;
    const next = { viewer, deadline: now + CHAT_LOAD_DEADLINE_MS };
    recordChatOwnerRetry(action, next);
    redialHostForRetry(hostId);
    reopenHostConnectionNow(hostId);
    try {
      retryProbe();
    } catch (cause) {
      clearChatOwnerRetry(action, next);
      appLogger.error(
        "[chat] Original computer retry failed",
        { hostId },
        cause,
      );
      return;
    }
    if (contactColdOwner(binding, action, next)) return;
    void binding.directory
      .refresh()
      .then(() => {
        contactColdOwner(binding, action, next);
      })
      .catch(() => {
        appLogger.warn("[chat] Original computer directory refresh failed", {
          hostId,
        });
      });
  };

  return { retry, pending: currentAttempt !== null && !expired };
}
