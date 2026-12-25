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
import { publishRecordListDeltaStamp } from "@/lib/records/record-list-delta-stamps";
import {
  observeOwnHistoryRecordChange,
  requestHistoryActivityRefresh,
} from "@/hooks/home/use-optimistic-activity-history-items";
import { useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import { invalidateCloudChatListOnRecordDelta } from "@/lib/chats/cloud-chat-list-cache";
import { invalidateScopedChatListStamp } from "@/stores/epics/open-epic/scoped-chat-records";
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
}

/**
 * The record-change PUSH stream, mounted once per app.
 *
 * ## Host-scoped, not per-tab
 *
 * `host.chatRecords.subscribe` is one subscription for every epic the host has
 * open PLUS its own-row changes, which exist outside any epic's lifetime (the
 * outbox drains whether or not the epic it belongs to is open). So the mount
 * sits beside `WorktreeChangedStreamMount` at app scope and frames name their
 * epic; routing them to the right open-epic session is this component's whole
 * job. A per-tab mount would open a socket per tab to say the same things and
 * would still miss the own-row deltas.
 *
 * ## Push is the trigger; the poll is the backup
 *
 * `useEpicSyncChatRecords`'s 20s `epic.listChatRecords` poll stays armed and
 * unchanged. This only removes latency: a host that predates the method never
 * advertises it, `useStreamMethodSupport` resolves `"unsupported"`, no client
 * is constructed, and the record table refreshes exactly as it did before. The
 * same arm covers a reconnect gap - deltas missed while the socket was down are
 * repaired by the next poll rather than by a replay no host retains a log for.
 *
 * ## The poll is the backup and the deltas keep it quiet
 *
 * Each record frame carries the LIST revision the write left behind.
 * This mount routes the rows as it always has and announces that stamp on the
 * epic's channel (`publishRecordListDeltaStamp`); the two record-list hooks
 * hold the revision they last answered with, and a stamp exactly one past it
 * lets them advance without re-reading. Without the announcement every change
 * would still cost one full snapshot per open tab at the next 20s tick - the
 * deltas would be fresh and the list would be re-shipped anyway.
 *
 * ## What has arrived together is applied together
 *
 * Every apply rebuilds the epic's whole chat list, and the host sends one frame
 * per row, so a list that fills row by row in a large epic cost the window one
 * rebuild per chat. A frame is therefore held until the frames already queued
 * behind it have been delivered, and the lot is applied as one change. It waits
 * for nothing that has not arrived: a task posted by the first frame runs after
 * the socket messages the browser hands over in one go, and a lone frame is
 * applied in the next task.
 *
 * ## Terminal closes reopen on the host's lane
 *
 * The transport's bounded UNAUTHORIZED give-up (and any other terminal close)
 * disposes the session, and a disposed session ignores `requestReconnect` and
 * wake-time `forceReconnect` alike. This mount used to swallow connection
 * status entirely, so one terminal close left the push plane dead until
 * reload - new agents stopped appearing in the canvas until the 20s poll's
 * next success, and not at all while the poll was failing too. A reopen lane
 * on the host's shared reconnect engine rebuilds the client on the same
 * backoff every notification-family stream uses.
 *
 * ## A delta for an epic with no live session is DROPPED, deliberately
 *
 * The registry is peeked, not acquired: constructing an epic session because a
 * record changed would open a Y.Doc replica and a stream for an epic nobody is
 * looking at. A closed epic re-reads the whole list when it next opens, so the
 * only thing dropping costs is freshness for a surface that is not on screen.
 * `peek` rather than `get` so a background delta cannot reorder the MRU and
 * evict the epic the user is actually in.
 *
 * ## A delta is applied only to a session bound to THIS stream's host
 *
 * `epicId` alone does not identify a destination. An epic session is pinned to
 * the host it was established on and survives an app-wide host change - a
 * re-point in flight, or a tab reopened on its original host - so the registry
 * can hold a session on host A while this subscription is dialling host B.
 * Routing by `epicId` alone would then apply B's rows to A's store: a record
 * that does not exist on A's plane would render in A's session, and every
 * affordance on it would address the wrong host. The session-scoped record
 * hook (`use-epic-chat-records.ts`) already reads
 * through `useEpicSessionHostClient` for exactly this reason; the stamp
 * comparison is how a host-scoped subscription reaches the same answer.
 *
 * A skipped delta costs latency only - the session's own 20s list read against
 * its own host is the backup for every dropped frame, as above.
 *
 * ## A collaborator's record can make the cloud list stale
 *
 * A collaborator's chat that goes private, is removed, or is shared reaches
 * this stream before the viewer's `epic.listCloudChats` answer moves, and
 * that list is what the task panel lists their bots and threads from. A
 * delta that shows such a chat other than the cached list holds it reads the
 * list again (`invalidateCloudChatListOnRecordDelta`).
 */
export function ChatRecordsStreamMount(): ReactNode {
  const queryClient = useQueryClient();
  const wsStreamClient = useWsStreamClient();
  const support = useStreamMethodSupport("host.chatRecords.subscribe");
  // Both the rebuild key AND the identity `acquireHostConnection` below binds
  // the reopen lane to - so it MUST come off the same `StreamRuntimeBinding`
  // as `wsStreamClient`, not a separately-updating resolver
  // (`useAddressableHostId` reads `readiness.hostId`, which the runtime's own
  // doc warns can name a different machine during a swap). One binding, one
  // answer: the lane always belongs to the host the client is dialling.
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
    // The identity the stream session subscribes as: whom its frames answer
    // for, taken from the client instance that answers them.
    const answeredForViewer = readStreamClientViewer(streamClient);
    const openedGeneration = readStreamClientViewerGeneration(streamClient);
    const invalidateHostStamps = (): void => {
      if (answeredForViewer === null) return;
      // A subscription boundary or an unparseable frame has no trusted task
      // ID. Reach warm sessions without acquiring or reordering any of them.
      for (const handle of getOpenEpicRegistry().liveHandles()) {
        if (getEpicSessionHandleHostId(handle) === hostId) {
          invalidateScopedChatListStamp(handle.store);
        }
      }
    };
    /** Frames delivered and not yet applied, in stream order. */
    const arrived: ArrivedFrame[] = [];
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
      // Peek, not acquire, for every delta kind - a record change must never
      // construct an epic session or reorder the MRU (see the doc above).
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle === null) return;
      // The session's host, not just its epic - see the doc above.
      if (getEpicSessionHandleHostId(handle) !== hostId) return;
      handle.store.getState().applyChatRecordDeltas(deltas);
      handle.store
        .getState()
        .applyChatRecordRefDeltas(deltas, answeredForViewer);
      if (answeredForViewer !== null) {
        for (const delta of deltas) {
          invalidateCloudChatListOnRecordDelta(
            queryClient,
            { hostId, viewerUserId: answeredForViewer, taskId: epicId },
            delta,
          );
        }
      }
      // AFTER the rows are dispatched, and only on the paths that dispatched
      // them: the stamp announces "this client now holds the list at that
      // revision", and announcing it for a delta that was dropped above - no
      // session, or another host's - would advance a held revision past rows
      // no store received. Both drops are early returns for exactly that
      // reason. One composite revision covers both record lists - see
      // `record-list-delta-stamps.ts`.
      // The one place a frame reaches the shared stamp: a frame answered for
      // an unknown viewer, or for one who is no longer signed in, announces
      // nothing, since the held revision may only advance past rows answered
      // for this viewer.
      if (
        answeredForViewer === null ||
        answeredForViewer !==
          (useAuthStore.getState().contextMetadata?.userId ?? null)
      ) {
        return;
      }
      for (const { listRevision } of frames) {
        publishRecordListDeltaStamp(epicId, listRevision);
      }
    };
    const turn = new MessageChannel();
    turn.port1.onmessage = applyArrived;
    const hostConnection = acquireHostConnection(hostId);
    let disposed = false;
    let currentClient: ChatRecordsStreamClient | null = null;
    const closeCurrentClient = (): void => {
      const client = currentClient;
      if (client === null) return;
      currentClient = null;
      invalidateHostStamps();
      client.close();
    };
    const reopenScheduler = hostConnection.reconnect.openReopenLane(() => {
      closeCurrentClient();
      openClient();
    }, isReopenableHostStreamClose);

    function openClient(): void {
      if (disposed) return;
      let client: ChatRecordsStreamClient | null = null;
      let openedAtMs = 0;
      if (
        openedGeneration === null ||
        openedGeneration !== currentViewerGeneration()
      )
        return;
      let subscriptionLost = false;
      const isCurrent = (): boolean =>
        currentClient === client &&
        openedGeneration === currentViewerGeneration() &&
        answeredForViewer ===
          (useAuthStore.getState().contextMetadata?.userId ?? null);
      client = new ChatRecordsStreamClient({
        wsStreamClient: streamClient,
        callbacks: {
          onDelta: (delta, listRevision) => {
            if (!isCurrent()) return;
            // A delivered delta is the usable-session proof for this stream
            // (it has no initial state frame to reset on).
            reopenScheduler.resetBackoff();
            if (arrived.push({ delta, listRevision }) === 1) {
              turn.port2.postMessage(null);
            }
          },
          onInvalidFrame: () => {
            if (isCurrent()) invalidateHostStamps();
          },
          onConnectionStatus: (status, reason, continuity) => {
            if (!isCurrent()) return;
            if (status === "reconnecting" && continuity === null) {
              if (!subscriptionLost) {
                subscriptionLost = true;
                invalidateHostStamps();
              }
            }
            if (status === "open") {
              openedAtMs = Date.now();
              if (continuity !== "continued") invalidateHostStamps();
              subscriptionLost = false;
              return;
            }
            if (status === "closed") {
              // Local admission denial can restart this same subscription.
              invalidateHostStamps();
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
      if (isCurrent()) invalidateHostStamps();
    }

    let authGeneration = currentViewerGeneration();
    const unsubscribeAuth = useAuthStore.subscribe(() => {
      const nextGeneration = currentViewerGeneration();
      if (nextGeneration === authGeneration) return;
      authGeneration = nextGeneration;
      // Answered for the viewer who has just left.
      arrived.length = 0;
      closeCurrentClient();
    });
    openClient();
    return () => {
      disposed = true;
      applyArrived();
      turn.port1.close();
      unsubscribeAuth();
      reopenScheduler.dispose();
      closeCurrentClient();
      hostConnection.release();
    };
  }, [hostId, queryClient, support, wsStreamClient]);

  return null;
}
