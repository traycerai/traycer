import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { EpicStatusStreamClient } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  pauseChatCreateProjection,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";

type PendingCreate = Pick<
  CreateChatRequestV18,
  "hostId" | "epicId" | "chatId" | "initialMessage"
>;

function matchingHandoff(request: PendingCreate, userId: string | null) {
  const { hostId, epicId, chatId, initialMessage } = request;
  if (!initialMessage) return null;
  const row = selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
    hostId,
    epicId,
    userId,
  });
  return row !== null &&
    !row.opensNewTask &&
    row.hostId === hostId &&
    row.chatId === chatId &&
    row.messageId === initialMessage.messageId &&
    row.clientActionId === initialMessage.clientActionId
    ? row
    : null;
}

/**
 * The original mutation owns its draft and IDs until this settles. A fresh
 * subscription on the destination also covers a step before the refusal
 * arrived, and a task whose open tab is served by another computer. The
 * create is sent again once; a second refusal reaches the caller. Every way
 * the wait ends without sending unpauses the draft's handoff first, so the
 * caller's failure applies to it.
 */
export async function sendWhenChatFileReady<T>(
  client: Pick<
    HostRequester<HostRpcRegistry>,
    "getActiveHostId" | "getRequestContextUserId"
  >,
  request: PendingCreate,
  send: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  const viewer = currentViewerGeneration();
  const owner = useAuthStore.getState().profile?.userId ?? null;
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof HostRpcError) || error.code !== "TASK_UPDATING")
      throw error;
    const current = () =>
      viewer === currentViewerGeneration() &&
      client.getActiveHostId() === request.hostId &&
      sendsAsQueueOwner(client, owner) &&
      !signal?.aborted;
    // The message can be shown as sent only after its request has left.
    const handoff = matchingHandoff(request, owner);
    const paused = handoff === null ? null : pauseChatCreateProjection(handoff);
    try {
      await waitForReady(request, error, current, signal);
      if (!current()) throw error;
    } catch (stopped) {
      paused?.release();
      throw stopped;
    }
    if (paused?.resume() === false) throw error;
    return send();
  }
}

async function waitForReady(
  { hostId, epicId }: PendingCreate,
  error: HostRpcError,
  current: () => boolean,
  signal: AbortSignal | undefined,
): Promise<void> {
  const { getEpicSessionController } =
    await import("@/lib/registries/epic-session-controller");
  if (!current()) throw error;
  const transport = getEpicSessionController().openStatusTransport(hostId);
  if (transport === null) throw error;
  let stream: EpicStatusStreamClient | undefined;
  const gate = { stopped: false };
  const ready = Promise.withResolvers<void>();
  const stop = () => {
    gate.stopped = true;
    ready.reject(error);
  };
  const off = subscribeViewerGeneration(stop);
  signal?.addEventListener("abort", stop);
  try {
    let generation: string | undefined;
    let epoch: string | undefined;
    let seq = -1;
    stream = new EpicStatusStreamClient({
      epicId,
      wsStreamClient: transport.wsStreamClient,
      callbacks: {
        onSnapshot(frame) {
          generation = frame.chatMigrationGeneration;
          epoch = frame.authorityEpoch;
          seq = -1;
          // A peer below 1.3 never states whether a create can land.
          if (stream?.servesChatMigration() !== true) {
            stop();
            return;
          }
          // Before the task opens the host knows neither the role nor the
          // migration; the snapshot it restates once open carries both.
          if (generation === undefined && frame.dirty === null) return;
          if (
            generation === undefined ||
            frame.deletion.state === "deleted" ||
            grantedRole(frame.permissionRole) === null
          )
            stop();
        },
        onTransition(frame) {
          if (frame.authorityEpoch !== epoch) return;
          if (
            frame.kind === "epicDeleted" ||
            (frame.kind === "permissionChanged" &&
              grantedRole(frame.permissionRole) === null)
          ) {
            stop();
            return;
          }
          if (
            frame.kind !== "chatMigrationResult" ||
            frame.generation !== generation ||
            frame.seq <= seq
          )
            return;
          seq = frame.seq;
          if (frame.chatCreateReadiness === "ready") ready.resolve();
        },
        onConnectionStatus(status) {
          if (status !== "open") generation = undefined;
          if (status === "closed") stop();
        },
      },
    });
    await ready.promise;
    if (gate.stopped) throw error;
  } finally {
    off();
    signal?.removeEventListener("abort", stop);
    stream?.close();
    transport.close();
  }
}
