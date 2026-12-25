import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  isPoolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { reopenHostConnectionNow } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  HOST_DOOR_STATE_POLICY,
  type HostDoorState,
} from "@traycer-clients/shared/host-transport/host-door-state";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  hostRefusesEpicStore,
  subscribeHostOlderThanDataRefusal,
} from "@/lib/chats/host-older-than-data-refusals";
import { isStartedHostEntry } from "@/lib/chats/chat-owner-pool-state";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { hostTransportKey } from "@/lib/host/transport-key";
import { appLogger } from "@/lib/logger";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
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
    !isPoolHostDirectoryEntry(entry) &&
    // A host the server starts and stops is asked only while it is there.
    (!isStartedHostEntry(entry) || lease?.status === "ready") &&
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
  scope: ChatOwnerRetryScope,
  viewer: string,
): {
  readonly entry: HostDirectoryEntry | null;
  readonly ready: boolean;
} | null {
  const { hostId, epicId } = scope;
  const auth = useAuthStore.getState();
  const entry = binding.directory.findById(hostId);
  const lease = useSelectionAuthorityStore
    .getState()
    .leases.find((item) => item.hostId === hostId);
  return authorizesCloudCapability(auth.status) &&
    auth.profile?.userId === viewer &&
    ownerCanRetry(entry, lease, hostDoorStateFor(hostId)) &&
    !hostRefusesEpicStore({
      hostId,
      epicId,
      hostVersion: entry?.version ?? null,
    })
    ? { entry, ready: lease?.status === "ready" }
    : null;
}

function coldOwnerStatusTarget(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  scope: ChatOwnerRetryScope,
  attempt: ChatOwnerRetryAttempt,
): HostClient<HostRpcRegistry> | "finished" | "needs-directory" {
  const { hostId } = scope;
  const { viewer, deadline } = attempt;
  if (deadline <= Date.now() || readChatOwnerRetry(scope, viewer) !== attempt) {
    return "finished";
  }
  const peer = readEligibleOwner(binding, scope, viewer);
  if (peer === null || peer.ready) return "finished";

  const client = resolveNamedHostClient(binding, hostId);
  const readiness = readHostReadiness(client);
  if (
    client === null ||
    !readiness.canExecute ||
    readiness.hostId !== hostId ||
    readiness.requestContextUserId !== viewer ||
    hostTransportKey(peer.entry) === null
  ) {
    return "needs-directory";
  }
  return client;
}

/** Returns false when refreshing the directory may give this attempt an endpoint. */
function contactColdOwner(
  queryClient: QueryClient,
  binding: HostRuntimeBinding<HostRpcRegistry>,
  scope: ChatOwnerRetryScope,
  attempt: ChatOwnerRetryAttempt,
): boolean {
  const target = coldOwnerStatusTarget(binding, scope, attempt);
  if (typeof target === "string") return target === "finished";
  const key = hostQueryKeys.method<HostRpcRegistry, "host.status">(
    scope.hostId,
    "host.status",
    {},
  );
  const readStatus = () => {
    // The addressed read can establish a connection before chat admission.
    const current = coldOwnerStatusTarget(binding, scope, attempt);
    return typeof current === "string"
      ? Promise.resolve(null)
      : current.request("host.status", {});
  };
  void queryClient
    .fetchQuery({
      queryKey: [...key, "chat-owner-retry", attempt.viewer, uuidv4()],
      queryFn: readStatus,
      networkMode: "always",
      retry: false,
      gcTime: 0,
    })
    .catch(() => undefined);
  return true;
}

/** Prod the named peer while the existing owner probe retains control of chat admission. */
export function useChatOriginalComputerRetry(
  action: ChatOriginalComputerRetry,
): { readonly retry: () => void; readonly pending: boolean } | null {
  const { hostId, epicId, instanceId, retryProbe } = action;
  const entry = useHostDirectoryEntry(hostId);
  const lease = useHostLease(hostId);
  const door = useHostDoorState(hostId);
  const binding = useHostBinding();
  const queryClient = useQueryClient();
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
  const subscribeToRefusal = useCallback(
    (listener: () => void) =>
      subscribeHostOlderThanDataRefusal(hostId, epicId, listener),
    [hostId, epicId],
  );
  const hostVersion = entry?.version ?? null;
  const readRefusal = useCallback(
    () => hostRefusesEpicStore({ hostId, epicId, hostVersion }),
    [hostId, epicId, hostVersion],
  );
  const refusesStore = useSyncExternalStore(
    subscribeToRefusal,
    readRefusal,
    readRefusal,
  );
  if (
    binding === null ||
    viewer === null ||
    refusesStore ||
    !ownerCanRetry(entry, lease, door)
  ) {
    return null;
  }

  const retry = (): void => {
    if (readEligibleOwner(binding, action, viewer) === null) return;
    if (readChatOwnerRetry(action, viewer) !== null) return;
    const next = { viewer, deadline: Date.now() + CHAT_LOAD_DEADLINE_MS };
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
    if (contactColdOwner(queryClient, binding, action, next)) return;
    void binding.directory
      .refresh()
      .then(() => {
        contactColdOwner(queryClient, binding, action, next);
      })
      .catch(() => {
        appLogger.warn("[chat] Original computer directory refresh failed", {
          hostId,
        });
      });
  };

  return { retry, pending: currentAttempt !== null };
}
