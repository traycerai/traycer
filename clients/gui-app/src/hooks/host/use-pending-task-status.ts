import { useEffect, useEffectEvent } from "react";
import {
  EPIC_STATUS_SUBSCRIBE_METHOD,
  EpicStatusStreamClient,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { useHostBinding } from "@/lib/host";
import { authLifetime } from "@/lib/auth/sign-in-lifetime";
import { readHostOwner } from "@/lib/host/host-owner";
import { sessionCreatedEpicHostId } from "@/lib/epics/session-created-epics";
import {
  getOpenEpicRegistry,
  getEpicSessionHostId,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

function ownsDestination(hostId: string, userId: string) {
  const owner = readHostOwner(hostId);
  return owner?.kind === "user" && owner.id === userId;
}

function publishedTask(epicId: string, userId: string, hostId: string) {
  const task = getOpenEpicRegistry().peek(epicId);
  const serving = getEpicSessionHostId(epicId);
  if (!task || task.userId !== userId || !serving || serving === hostId)
    return null;
  const state = task.store.getState();
  if (
    !ownsDestination(hostId, userId) ||
    !state.snapshotLoaded ||
    state.hostTransportStatus !== "open" ||
    state.cloudSyncStatus !== "connected" ||
    state.durabilityStatus !== "cloud" ||
    state.permissionRole !== "owner" ||
    !state.statusAuthorityEpoch ||
    state.accessLost ||
    state.epicDeleted
  )
    return null;
  return task;
}

/**
 * The sending window can ask the destination to open an already published
 * task created for this send during setup or file preparation. Its landing
 * record and this window's create marker must agree. The lane open may save
 * older work, so an empty result from an unarchived list cannot admit it.
 * Keep the subscription when preparation finishes. The create takes its own
 * lease and checks its own permission.
 */
export function usePendingTaskStatus(input: {
  readonly epicId: string | null;
  readonly userId: string | null;
  readonly hostId: string | null;
  readonly waiting: boolean;
  readonly admission: number | null;
  readonly createdTaskHostId?: string;
}): void {
  const { epicId, userId, hostId, waiting, admission, createdTaskHostId } =
    input;
  const binding = useHostBinding();
  const canBegin = useEffectEvent(() => waiting && isDocumentVisible());
  useEffect(() => {
    if (
      !binding ||
      !epicId ||
      !userId ||
      !hostId ||
      !canBegin() ||
      createdTaskHostId === undefined ||
      sessionCreatedEpicHostId(epicId) !== createdTaskHostId
    )
      return;
    const destination = hostId;
    const taskId = epicId;
    const viewer = userId;
    const cleanup = new Set<() => void>();
    let stopped = false;
    const isStopped = () => stopped;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      for (const release of cleanup) release();
      cleanup.clear();
    };
    const lifetime = authLifetime(binding.auth, stop);
    if (lifetime.ended) return;
    cleanup.add(lifetime.dispose);
    cleanup.add(
      subscribeDocumentVisibility(() => {
        if (!isDocumentVisible()) stop();
      }),
    );
    const timeout = setTimeout(stop, 30_000);
    cleanup.add(() => clearTimeout(timeout));
    let started = false;
    const check = () => {
      if (stopped) return;
      if (!hasReadyRemoteSession(destination)) {
        if (started) stop();
        return;
      }
      if (started || !canBegin()) return;
      started = true;
      void open().catch(stop);
    };
    async function open() {
      const { getEpicSessionController } =
        await import("@/lib/registries/epic-session-controller");
      if (
        stopped ||
        !canBegin() ||
        lifetime.ended ||
        binding?.auth.chosenSignIn().userId !== viewer ||
        useAuthStore.getState().profile?.userId !== viewer ||
        !getNegotiatedStreamMethodVersion(
          destination,
          EPIC_STATUS_SUBSCRIBE_METHOD,
        )
      )
        return stop();
      const task = publishedTask(taskId, viewer, destination);
      if (!task || task.store.getState().chats.allIds.length !== 0)
        return stop();
      const { statusAuthorityEpoch, permissionRevision } =
        task.store.getState();
      const validate = () => {
        const current = task.store.getState();
        if (
          publishedTask(taskId, viewer, destination) !== task ||
          current.permissionRevision !== permissionRevision ||
          current.statusAuthorityEpoch !== statusAuthorityEpoch
        )
          stop();
      };
      cleanup.add(getOpenEpicRegistry().subscribe(validate));
      cleanup.add(task.store.subscribe(validate));
      if (sessionCreatedEpicHostId(taskId) !== createdTaskHostId) return stop();
      const transport =
        getEpicSessionController().openStatusTransport(destination);
      if (!transport) return stop();
      if (isStopped()) return transport.close();
      cleanup.add(() => transport.close());
      const stream = new EpicStatusStreamClient({
        epicId: taskId,
        wsStreamClient: transport.wsStreamClient,
        callbacks: {
          onSnapshot(frame) {
            if (
              frame.deletion.state === "deleted" ||
              (frame.permissionRole !== "owner" &&
                (frame.permissionRole !== null || frame.dirty !== null))
            )
              stop();
          },
          onTransition(frame) {
            if (
              frame.kind === "epicDeleted" ||
              (frame.kind === "permissionChanged" &&
                frame.permissionRole !== "owner")
            )
              stop();
          },
          onConnectionStatus(status) {
            if (status === "closed" || status === "reconnecting") stop();
          },
        },
      });
      if (isStopped()) stream.close();
      else cleanup.add(() => stream.close());
    }
    cleanup.add(subscribeRemoteSessionReadiness(check));
    check();
    return stop;
  }, [binding, epicId, hostId, userId, admission, createdTaskHostId]);
}
