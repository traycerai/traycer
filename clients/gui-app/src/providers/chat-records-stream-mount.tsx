import { useEffect, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChatRecordsStreamClient,
  type ChatRecordDelta,
} from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  readStreamClientViewer,
  readStreamClientViewerGeneration,
  useStreamHostId,
  useStreamMethodSupport,
  useWsStreamClient,
} from "@/lib/host/stream-runtime-context";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  publishRecordListDeltaStamp,
  type ShortRecordListChange,
} from "@/lib/records/record-list-delta-stamps";
import {
  noteShortWorkerUpsert,
  shortWorkerDeltaIsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  holdsShortChatList,
  noteShortListFrameRevision,
  takeShortChatListDelta,
} from "@/lib/chats/short-chat-list-membership";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  observeOwnHistoryRecordChange,
  requestHistoryActivityRefresh,
} from "@/hooks/home/use-optimistic-activity-history-items";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import { invalidateCloudChatListOnRecordDelta } from "@/lib/chats/cloud-chat-list-cache";
import {
  noteRecordListPositionLost,
  noteRecordStream,
} from "@/lib/chats/record-stream-coverage";
import { noteChatLookupDelta } from "@/lib/chats/ensure-chats-held";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";

/**
 * A session that stayed open at least this long before closing counts as
 * healthy, resetting the reopen lane's backoff even if it carried no deltas.
 * Mirrors the reconnect engine's rebuild-pacer healthy-lifetime constant.
 */
const HEALTHY_SESSION_RESET_MS = 30_000;
interface ArrivedFrame {
  readonly delta: ChatRecordDelta;
  readonly listRevision: RecordListRevision;
  readonly listRevisionWithoutAgents: RecordListRevision | null;
}

function applyShortFrame(
  handle: OpenEpicStoreHandle,
  frame: ArrivedFrame,
  viewer: string | null,
): ShortRecordListChange {
  const { delta, listRevisionWithoutAgents: revision } = frame;
  const state = handle.store.getState();
  noteChatLookupDelta(
    handle,
    delta.kind === "upsert" ? delta.record.chatId : delta.chatId,
  );
  const change = takeShortChatListDelta(handle.store, delta);
  const concernsList = change?.concernsList ?? false;
  const worker = delta.kind === "upsert" && delta.record.chatKind === "agent";
  if (delta.kind === "upsert" && shortUpsertRefused(handle, delta)) {
    return { revision, concernsList, applied: false };
  }
  const route =
    (!worker && concernsList) || shortWorkerDeltaIsHeld(handle, delta);
  if (change !== null && change.leaving.length > 0) {
    const keptKey =
      worker && route
        ? chatRecordKey(
            delta.record.ownerUserId,
            delta.record.originHostId,
            delta.record.chatId,
          )
        : null;
    state.applyChatRowsReadById(
      [],
      change.leaving.filter(
        (row) =>
          chatRecordKey(row.ownerUserId, row.originHostId, row.chatId) !==
          keptKey,
      ),
      undefined,
    );
  }
  if (route) {
    state.applyChatRecordDeltas([delta]);
    if (handle.store.getState().evictedChatIds !== state.evictedChatIds) {
      noteRecordListPositionLost(handle.store);
    }
    state.applyChatRecordRefDeltas([delta], viewer);
    if (worker) noteShortWorkerUpsert(handle, delta.record);
  }
  return { revision, concernsList, applied: true };
}

function shortUpsertRefused(
  handle: OpenEpicStoreHandle,
  delta: Extract<ChatRecordDelta, { kind: "upsert" }>,
): boolean {
  const state = handle.store.getState();
  if (!state.refusesChatRow(delta.record, null)) return false;
  // A point read can re-establish access. The stream alone cannot.
  if (
    delta.record.chatKind === "agent" &&
    !state.refusesChatRow(delta.record, state.chatRecordRefs.seq)
  ) {
    shortWorkerDeltaIsHeld(handle, delta);
  }
  return true;
}

function applyRecordDeltas(
  handle: OpenEpicStoreHandle,
  deltas: readonly ChatRecordDelta[],
  viewer: string | null,
): void {
  for (const delta of deltas) {
    noteChatLookupDelta(
      handle,
      delta.kind === "upsert" ? delta.record.chatId : delta.chatId,
    );
  }
  const state = handle.store.getState();
  state.applyChatRecordDeltas(deltas);
  if (handle.store.getState().evictedChatIds !== state.evictedChatIds) {
    noteRecordListPositionLost(handle.store);
  }
  state.applyChatRecordRefDeltas(deltas, viewer);
}

function applyTaskFrames(
  handle: OpenEpicStoreHandle,
  frames: readonly ArrivedFrame[],
  deltas: readonly ChatRecordDelta[],
  viewer: string | null,
): readonly ShortRecordListChange[] | null {
  if (holdsShortChatList(handle.store)) {
    return frames.map((frame) => applyShortFrame(handle, frame, viewer));
  }
  applyRecordDeltas(handle, deltas, viewer);
  return null;
}

/**
 * The record-change PUSH stream, mounted once per app.
 *
 * ## Host-scoped, not per-tab
 *
 * One host stream covers open epics and the host's own rows. The outbox can
 * drain after a task closes, so update History even without an open session.
 *
 * ## Push is the trigger; the poll is the backup
 *
 * Keep the 20s epic.listChatRecords poll. It covers unsupported hosts and
 * missed frames after disconnects because the host has no replay log.
 *
 * ## The poll is the backup and the deltas keep it quiet
 *
 * After applying the batch, publish its revisions in order if the
 * viewer's user ID is still present and unchanged. One-step advances
 * can save a full list read on the next poll.
 *
 * ## What has arrived together is applied together
 *
 * Applying one row rebuilds the list. Group queued frames by epic in
 * stream order on the next task, or flush on cleanup, without waiting
 * for future messages.
 *
 * ## Terminal closes reopen on the host's lane
 *
 * A terminal close disposes the session, which then ignores reconnects.
 * For recoverable closes, rebuild on the host's shared reconnect backoff.
 *
 * ## A delta for an epic with no live session is DROPPED, deliberately
 *
 * Peek to avoid opening an unused replica or changing the MRU order and
 * evicting the active epic. A closed epic reads the full list on reopen.
 *
 * ## A delta is applied only to a session bound to THIS stream's host
 *
 * A session can stay pinned to another host across a switch. Checking just
 * the epic ID could send actions on a row to the wrong machine. The session
 * polls its own host to recover missed updates.
 *
 * ## A collaborator's record can make the cloud list stale
 *
 * Invalidate the viewer's cached epic.listCloudChats when a collaborator's
 * record change disagrees with it so the task panel reflects sharing,
 * removal and privacy changes.
 */
export function ChatRecordsStreamMount(): ReactNode {
  const queryClient = useQueryClient();
  const wsStreamClient = useWsStreamClient();
  const support = useStreamMethodSupport("host.chatRecords.subscribe");
  // Use the client's binding for both the rebuild key and the reopen lane.
  // A separate readiness lookup can name another host during a switch.
  const hostId = useStreamHostId();

  useEffect(() => {
    if (
      wsStreamClient === null ||
      hostId === null ||
      support === "unsupported"
    ) {
      return;
    }
    // Narrowed capture: the guard above does not narrow `wsStreamClient`
    // inside the nested `openClient` function declaration.
    const streamClient = wsStreamClient;
    const recordHostId = hostId;
    const noteOpen = (isOpen: boolean, shortList: boolean): void =>
      noteRecordStream(hostId, isOpen, shortList);
    /** Frames delivered and not yet applied, in stream order. */
    const arrived: ArrivedFrame[] = [];
    let disposed = false;
    // The identity the stream session subscribes as: whom its frames answer
    // for, taken from the client instance that answers them.
    const answeredForViewer = readStreamClientViewer(streamClient);
    const ownsViewer = (): boolean =>
      answeredForViewer !== null &&
      answeredForViewer === useAuthStore.getState().contextMetadata?.userId;
    const noteHistory = (userId: string, delta: ChatRecordDelta): void => {
      if (delta.kind === "upsert") {
        // The one helper, so a team host's environment-owned `own` row
        // counts as the viewer's. The frame was answered for the identity
        // its stream session opened under, so its `own` word is trusted
        // only while that is still the viewer.
        if (
          isChatVisibleToUser(
            delta.record.origin,
            delta.record.ownerUserId,
            userId,
            answeredForViewer,
          )
        ) {
          observeOwnHistoryRecordChange(
            userId,
            delta.epicId,
            delta.record.updatedAt,
          );
        }
      } else {
        // The frozen removal frame has no owner. A bounded page refresh
        // covers own deletes without projecting a collaborator's activity.
        requestHistoryActivityRefresh(userId);
      }
    };

    const applyArrived = (): void => {
      const framesByEpic = new Map<string, ArrivedFrame[]>();
      for (const frame of arrived.splice(0)) {
        const frames = framesByEpic.get(frame.delta.epicId);
        if (frames === undefined) framesByEpic.set(frame.delta.epicId, [frame]);
        else frames.push(frame);
      }
      for (const [epicId, frames] of framesByEpic) applyFrames(epicId, frames);
    };
    const applyFrames = (
      epicId: string,
      frames: readonly ArrivedFrame[],
    ): void => {
      const deltas = frames.map((frame) => frame.delta);
      // The stream also carries own-row changes for closed tasks. History
      // needs that edge even when there is no epic session to route into.
      const userId = useAuthStore.getState().contextMetadata?.userId;
      if ((userId ?? null) !== answeredForViewer) return;
      if (userId !== undefined) {
        for (const delta of deltas) noteHistory(userId, delta);
      }
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle === null) return;
      if (getEpicSessionHandleHostId(handle) !== hostId) return;
      const short = applyTaskFrames(handle, frames, deltas, answeredForViewer);
      if (answeredForViewer !== null) {
        for (const delta of deltas) {
          invalidateCloudChatListOnRecordDelta(
            queryClient,
            { hostId, viewerUserId: answeredForViewer, taskId: epicId },
            delta,
          );
        }
      }
      // Publish the composite revision for both lists only after dispatching
      // the rows. A skipped session or host must never advance the revision.
      // Recheck the viewer so an unknown or signed-out viewer's frames cannot
      // advance another viewer's lists.
      if (!ownsViewer()) return;
      for (const [index, frame] of frames.entries()) {
        noteShortListFrameRevision(
          handle.store,
          frame.listRevisionWithoutAgents,
        );
        publishRecordListDeltaStamp(
          epicId,
          frame.listRevision,
          short?.[index] ?? null,
        );
      }
    };
    const turn = new MessageChannel();
    turn.port1.onmessage = applyArrived;
    const hostConnection = acquireHostConnection(hostId);
    let currentClient: ChatRecordsStreamClient | null = null;
    const reopenScheduler = hostConnection.reconnect.openReopenLane(() => {
      const client = currentClient;
      currentClient = null;
      client?.close();
      openClient();
    }, isReopenableHostStreamClose);

    function openClient(): void {
      if (disposed) return;
      let client: ChatRecordsStreamClient | null = null;
      let openedAtMs = 0;
      const openedGeneration = readStreamClientViewerGeneration(streamClient);
      if (
        openedGeneration === null ||
        openedGeneration !== currentViewerGeneration()
      )
        return;
      client = new ChatRecordsStreamClient({
        wsStreamClient: streamClient,
        callbacks: {
          onDelta: (delta, listRevision, listRevisionWithoutAgents) => {
            if (
              currentClient !== client ||
              openedGeneration !== currentViewerGeneration()
            )
              return;
            // A delivered delta is the usable-session proof for this stream
            // (it has no initial state frame to reset on).
            reopenScheduler.resetBackoff();
            if (
              arrived.push({
                delta,
                listRevision,
                listRevisionWithoutAgents: listRevisionWithoutAgents ?? null,
              }) === 1
            ) {
              turn.port2.postMessage(null);
            }
          },
          onDecodeLoss: () => {
            if (
              currentClient === client &&
              openedGeneration === currentViewerGeneration() &&
              ownsViewer()
            ) {
              noteRecordListPositionLost(recordHostId);
            }
          },
          onConnectionStatus: (status, reason, negotiated) => {
            if (currentClient !== client) return;
            if (status !== "open") applyArrived();
            noteOpen(
              status === "open",
              negotiated?.major === 1 && negotiated.minor >= 16,
            );
            if (status === "open") {
              openedAtMs = Date.now();
              return;
            }
            if (status === "closed") {
              // Deltas are the only frame this stream carries, so a healthy
              // but QUIET session would otherwise never reset the lane and
              // the backoff would ratchet one-way across the client's
              // lifetime. A session that stayed open past the healthy-dwell
              // is evidence enough (same shape as the engine's rebuild
              // pacer's healthy-lifetime reset).
              if (
                openedAtMs !== 0 &&
                Date.now() - openedAtMs >= HEALTHY_SESSION_RESET_MS
              ) {
                reopenScheduler.resetBackoff();
              }
              reopenScheduler.scheduleAfterClose(reason);
            }
          },
        },
      });
      currentClient = client;
    }

    let authGeneration = currentViewerGeneration();
    const unsubscribeAuth = useAuthStore.subscribe(() => {
      const nextGeneration = currentViewerGeneration();
      if (nextGeneration === authGeneration) return;
      authGeneration = nextGeneration;
      // Answered for the viewer who has just left.
      arrived.length = 0;
      const client = currentClient;
      currentClient = null;
      client?.close();
      noteOpen(false, false);
    });
    openClient();
    return () => {
      disposed = true;
      applyArrived();
      turn.port1.close();
      unsubscribeAuth();
      reopenScheduler.dispose();
      const client = currentClient;
      currentClient = null;
      client?.close();
      noteOpen(false, false);
      hostConnection.release();
    };
  }, [hostId, queryClient, support, wsStreamClient]);

  return null;
}
