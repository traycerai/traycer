import {
  cloudPartRequests,
  cloudResolverRequests,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  poolWindowSkeleton,
  poolWindowSnapshot,
} from "./published-chat-tile-test-support";

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  chatSubscribeV17,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/contracts";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { readReadyDurablePoolHandshake } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import { type ReadyPoolSessionFixture } from "@traycer-clients/shared/host-transport/remote/__tests__/ready-session-fixture";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import * as cloudChatReader from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

installPublishedChatTileHooks();

describe("TabGroupView with the live and published chat renderers", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    canvasChatNode,
    createCanvasAuthority,
    currentPoolCredentials,
    deliverWindow,
    ensureInitialPoolFailureNotification,
    expectOnePoolFailureNotification,
    installRealPoolChatTransport,
    mountPoolSession,
    OWNER_NODE,
    poolFailureNotificationId,
    PRODUCER_CHAT_INVALID_FATAL,
    REMOTE_POOL_INCOMPATIBLE_DETAILS,
    renderCanvasWithCloudChatRow,
    restoreCanvasOwner,
    retirePoolSessionFixtures,
    routeNewChatStreamsToRealPoolTransport,
    routeNewChatStreamsToRecordingTransport,
    TAB_ID,
    TASK_ID,
    waitForCanvasHandle,
    waitForPoolReady,
  } = canvas;

  it.each([
    {
      arrival: "A refusal first",
      candidatePolicy: "durable" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
    {
      arrival: "A refusal first",
      candidatePolicy: "durable" as const,
      backgroundFailure: true,
      postAdoptionFailure: false,
    },
    {
      arrival: "A refusal first",
      candidatePolicy: "durable" as const,
      backgroundFailure: false,
      postAdoptionFailure: true,
    },
    {
      arrival: "A refusal first",
      candidatePolicy: "one-shot" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
    {
      arrival: "B ready first",
      candidatePolicy: "durable" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
    {
      arrival: "B ready first",
      candidatePolicy: "one-shot" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
  ])(
    "reconciles the clicked pool tile when $candidatePolicy B becomes ready with $arrival (background failure: $backgroundFailure, after-adoption failure: $postAdoptionFailure)",
    async ({
      arrival,
      candidatePolicy,
      backgroundFailure,
      postAdoptionFailure,
    }) => {
      retirePoolSessionFixtures();
      const poolAEntry = poolHostDirectoryEntry(
        "wss://pool-prior.test/v1/session",
      );
      const poolBEntry = poolHostDirectoryEntry(
        "wss://pool-current.test/v1/session",
      );
      if (poolAEntry === null || poolBEntry === null) {
        throw new Error("pool test entries must build");
      }
      act(() => canvas.setPoolDirectoryEntryForTest?.(poolAEntry));
      useAppLocalNotificationsStore.getState().activateIdentity("u-1");
      const notificationIdsBefore = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];
      const poolA = mountPoolSession(
        poolAEntry,
        chatSubscribeV17.schemaVersion,
        "durable",
        false,
      );
      installRealPoolChatTransport();
      createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
      renderCanvasWithCloudChatRow(true);
      await advanceLegendListTime(0);

      fireEvent.click(
        screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
      );
      await waitFor(() => {
        expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
          type: "chat",
          id: OWNER_NODE.id,
          hostId: OWNER_NODE.hostId,
          ownerUserId: "u-1",
        });
      });
      const clickedNode = canvasChatNode(OWNER_NODE.id);
      if (clickedNode === null) {
        throw new Error("expected the sidebar click to persist a live tile");
      }
      const poolHandle = await waitForCanvasHandle(clickedNode, "pool");
      expect(poolHandle.servingHostId).toBe(POOL_ID);
      await waitFor(() => expect(poolA.peer.opens).toHaveLength(1));
      expect(poolA.peer.subscribeFrames).toHaveLength(0);
      let refusedPoolCopyObserved = false;
      let notificationIdsAtFatalClose: readonly string[] | null = null;
      const stopPoolObservation = poolHandle.store.subscribe(() => {
        const state = poolHandle.store.getState();
        if (
          state.fatalClose?.code === "INCOMPATIBLE" &&
          state.poolCopyRefusal !== null
        ) {
          refusedPoolCopyObserved = true;
          notificationIdsAtFatalClose ??= [
            ...useAppLocalNotificationsStore.getState().orderedIds,
          ];
        }
      });
      onTestFinished(stopPoolObservation);

      const makePoolBReady = async (): Promise<ReadyPoolSessionFixture> => {
        act(() => canvas.setPoolDirectoryEntryForTest?.(poolBEntry));
        const fixture = mountPoolSession(
          poolBEntry,
          chatSubscribeV18.schemaVersion,
          candidatePolicy,
          true,
        );
        fixture.start();
        await waitForPoolReady(fixture);
        return fixture;
      };

      const expectNoEarlySubscribe = (
        fixture: ReadyPoolSessionFixture | null,
      ): void => {
        if (fixture !== null) {
          expect(fixture.peer.subscribeFrames).toHaveLength(0);
        }
      };

      const expectOrdinaryFailure = (
        idsAtFatalClose: readonly string[] | null | undefined,
        reason: string | undefined,
      ): void => {
        if (backgroundFailure || postAdoptionFailure) return;
        if (idsAtFatalClose !== undefined) {
          expect(idsAtFatalClose).toHaveLength(
            notificationIdsBefore.length + 1,
          );
        }
        expectOnePoolFailureNotification(notificationIdsBefore, reason);
      };

      const proveBackgroundRetryStaysRead = async (
        candidatePool: ReadyPoolSessionFixture,
        streamId: number,
      ): Promise<void> => {
        const notificationId = ensureInitialPoolFailureNotification(
          notificationIdsBefore,
        );
        const notifications = useAppLocalNotificationsStore.getState();
        const initialFailure = notifications.byId[notificationId];
        expect(initialFailure).toBeDefined();
        const existingRowIds = [...notifications.orderedIds];
        act(() =>
          useAppLocalNotificationsStore
            .getState()
            .markAsRead(notificationId, Date.now()),
        );
        const readFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(readFailure).toBeDefined();
        expect(readFailure.readAt).not.toBeNull();

        const currentPoolHandle = await waitForCanvasHandle(
          clickedNode,
          "pool",
        );
        const poolBHandshake = candidatePool.currentHandshake();
        if (poolBHandshake === null) {
          throw new Error("expected B's ready pool handshake");
        }
        let poolBAttemptOpened = false;
        const stopPoolBObservation = currentPoolHandle.store.subscribe(() => {
          const state = currentPoolHandle.store.getState();
          if (
            state.poolStreamHandshake === poolBHandshake &&
            state.connectionStatus === "open"
          ) {
            poolBAttemptOpened = true;
          }
        });
        onTestFinished(stopPoolBObservation);
        act(() =>
          candidatePool.sendStreamFatal(
            streamId,
            REMOTE_POOL_INCOMPATIBLE_DETAILS,
          ),
        );
        await waitFor(() => {
          const state = currentPoolHandle.store.getState();
          expect(state.poolStreamHandshake).toBe(poolBHandshake);
          expect(state.fatalClose?.reason).toBe(
            REMOTE_POOL_INCOMPATIBLE_DETAILS.reason,
          );
        });
        expect(poolBAttemptOpened).toBe(false);
        expect(
          useAppLocalNotificationsStore.getState().byId[notificationId],
        ).toEqual(readFailure);
        expect(useAppLocalNotificationsStore.getState().unreadCount).toBe(0);
        expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
          existingRowIds,
        );
        expect(await screen.findByText("here is the change")).not.toBeNull();
        expect(poolA.peer.subscribeFrames).toHaveLength(0);
        expect(candidatePool.peer.subscribeFrames).toHaveLength(1);
      };

      const proveAdoptedFailureRefreshes = async (
        candidatePool: ReadyPoolSessionFixture,
        streamId: number,
        currentPoolHandle: ChatSessionStoreHandle,
      ): Promise<void> => {
        const notificationId = ensureInitialPoolFailureNotification(
          notificationIdsBefore,
        );
        const priorFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(priorFailure).toBeDefined();
        expect(currentPoolHandle.store.getState()).toMatchObject({
          connectionStatus: "open",
          snapshotLoaded: true,
          poolCopyRefusal: null,
        });
        act(() =>
          useAppLocalNotificationsStore
            .getState()
            .markAsRead(notificationId, Date.now()),
        );
        const readFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(readFailure).toBeDefined();
        act(() =>
          candidatePool.sendStreamFatal(
            streamId,
            REMOTE_POOL_INCOMPATIBLE_DETAILS,
          ),
        );
        await waitFor(() => {
          const state = currentPoolHandle.store.getState();
          expect(state.poolStreamHandshake).toBe(
            candidatePool.currentHandshake(),
          );
          expect(state.fatalClose?.reason).toBe(
            REMOTE_POOL_INCOMPATIBLE_DETAILS.reason,
          );
        });
        const refreshedFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(refreshedFailure.readAt).toBeNull();
        expect(refreshedFailure.updatedAt).toBeGreaterThanOrEqual(
          readFailure.updatedAt,
        );
        expect(useAppLocalNotificationsStore.getState().unreadCount).toBe(1);
        expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([
          notificationId,
        ]);
      };

      const read = vi.spyOn(cloudChatReader, "readCloudChat");
      onTestFinished(() => read.mockRestore());
      const poolBBeforeA =
        arrival === "B ready first" ? await makePoolBReady() : null;
      expectNoEarlySubscribe(poolBBeforeA);
      act(() => poolA.acknowledgeOpen());
      await waitFor(() => expect(refusedPoolCopyObserved).toBe(true));
      const poolRefusalReason = poolHandle.store.getState().fatalClose?.reason;
      expectOrdinaryFailure(notificationIdsAtFatalClose, poolRefusalReason);
      await waitFor(() => {
        expect(cloudResolverRequests).toContainEqual({
          taskId: TASK_ID,
          chatId: OWNER_NODE.id,
          ownerUserId: "u-1",
        });
      });
      const readResult = read.mock.results.at(0);
      if (readResult?.type !== "return") {
        throw new Error("expected the published copy read to start");
      }
      // The part requests follow Web Crypto verification of the head.
      await act(async () => {
        await readResult.value;
      });
      expect(cloudPartRequests.length).toBeGreaterThan(0);
      expect(await screen.findByText("here is the change")).not.toBeNull();
      expectOrdinaryFailure(undefined, poolRefusalReason);

      const poolB = poolBBeforeA ?? (await makePoolBReady());
      expect(poolA.transport.session).not.toBe(poolB.transport.session);
      expect(poolB.currentHandshake()?.get("chat.subscribe")).toEqual(
        chatSubscribeV18.schemaVersion,
      );

      const { userId, bearer } = currentPoolCredentials();
      const durableCandidate = readReadyDurablePoolHandshake(
        poolB.entry,
        userId,
        bearer,
      );
      if (candidatePolicy === "durable") {
        expect(durableCandidate).toBe(poolB.currentHandshake());
        await waitFor(() => expect(poolB.peer.subscribeFrames).toHaveLength(1));
        const subscribe = poolB.peer.subscribeFrames.at(0);
        if (subscribe === undefined) {
          throw new Error("expected B's one chat.subscribe frame");
        }
        expect(subscribe.json.method).toBe("chat.subscribe");
        if (backgroundFailure) {
          await proveBackgroundRetryStaysRead(poolB, subscribe.streamId);
          return;
        }
        const snapshot = poolWindowSnapshot(
          "u-1",
          "The selected B stream is live",
          OWNER_NODE.hostId,
        );
        poolB.sendStreamFrame(subscribe.streamId, { ...snapshot });
        poolB.sendStreamFrame(subscribe.streamId, {
          ...poolWindowSkeleton(snapshot),
        });
        expect(
          await screen.findByText("The selected B stream is live"),
        ).not.toBeNull();
        const currentPoolHandle = await waitForCanvasHandle(
          clickedNode,
          "pool",
        );
        expect(currentPoolHandle.store.getState().poolCopyRefusal).toBeNull();
        expect(poolA.peer.subscribeFrames).toHaveLength(0);
        expect(poolB.peer.subscribeFrames).toHaveLength(1);
        if (!postAdoptionFailure) {
          expectOnePoolFailureNotification(
            notificationIdsBefore,
            poolRefusalReason,
          );
        }
        if (postAdoptionFailure) {
          await proveAdoptedFailureRefreshes(
            poolB,
            subscribe.streamId,
            currentPoolHandle,
          );
        }
      } else {
        expect(durableCandidate).toBeNull();
        expect(poolB.peer.subscribeFrames).toHaveLength(0);
        expect(canvas.canvasStreamCallbacks).toHaveLength(1);
        expect(await screen.findByText("here is the change")).not.toBeNull();
        expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
        expectOnePoolFailureNotification(
          notificationIdsBefore,
          poolRefusalReason,
        );
      }
    },
  );

  it.each([
    {
      order: "owner snapshot before replacement OPEN",
      ownerFirst: true,
      ownerFatalBeforeSnapshot: false,
    },
    {
      order: "replacement OPEN before owner snapshot",
      ownerFirst: false,
      ownerFatalBeforeSnapshot: false,
    },
    {
      order: "replacement OPEN then owner fatal before owner snapshot",
      ownerFirst: false,
      ownerFatalBeforeSnapshot: true,
    },
  ])(
    "settles the live chat to the owner when $order",
    async ({ ownerFirst, ownerFatalBeforeSnapshot }) => {
      retirePoolSessionFixtures();
      const poolAEntry = poolHostDirectoryEntry(
        "wss://pool-owner-race-prior.test/v1/session",
      );
      const poolBEntry = poolHostDirectoryEntry(
        "wss://pool-owner-race-current.test/v1/session",
      );
      if (poolAEntry === null || poolBEntry === null) {
        throw new Error("pool race entries must build");
      }
      act(() => canvas.setPoolDirectoryEntryForTest?.(poolAEntry));
      useAppLocalNotificationsStore.getState().activateIdentity("u-1");
      const notificationIdsBefore = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];
      const poolA = mountPoolSession(
        poolAEntry,
        chatSubscribeV17.schemaVersion,
        "durable",
        false,
      );
      installRealPoolChatTransport();
      const authority = createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
      renderCanvasWithCloudChatRow(true);
      await advanceLegendListTime(0);
      fireEvent.click(
        screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
      );

      const clickedNode = await waitFor(() => {
        const candidate = canvasChatNode(OWNER_NODE.id);
        expect(candidate).not.toBeNull();
        return candidate;
      });
      if (clickedNode === null)
        throw new Error("expected the clicked chat tile");
      const poolAHandle = await waitForCanvasHandle(clickedNode, "pool");
      await waitFor(() => expect(poolA.peer.opens).toHaveLength(1));
      let notificationIdsAtFatalClose: readonly string[] | null = null;
      const stopFatalCloseObservation = poolAHandle.store.subscribe(() => {
        if (
          notificationIdsAtFatalClose === null &&
          poolAHandle.store.getState().fatalClose?.code === "INCOMPATIBLE"
        ) {
          notificationIdsAtFatalClose = [
            ...useAppLocalNotificationsStore.getState().orderedIds,
          ];
        }
      });
      onTestFinished(stopFatalCloseObservation);
      act(() => poolA.acknowledgeOpen());
      await waitFor(() => {
        expect(poolAHandle.store.getState().fatalClose?.code).toBe(
          "INCOMPATIBLE",
        );
        expect(poolAHandle.store.getState().poolCopyRefusal).not.toBeNull();
      });
      expect(notificationIdsAtFatalClose).toHaveLength(
        notificationIdsBefore.length + 1,
      );
      expectOnePoolFailureNotification(
        notificationIdsBefore,
        poolAHandle.store.getState().fatalClose?.reason,
      );
      const notificationIdsAfterRefusal = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];
      expect(await screen.findByText("here is the change")).not.toBeNull();

      act(() => canvas.setPoolDirectoryEntryForTest?.(poolBEntry));
      const poolB = mountPoolSession(
        poolBEntry,
        chatSubscribeV18.schemaVersion,
        "durable",
        false,
      );
      poolB.start();
      await waitFor(() => expect(poolB.peer.opens).toHaveLength(1));

      const callbacksBeforeOwnerReturns = canvas.canvasStreamCallbacks.length;
      routeNewChatStreamsToRecordingTransport();
      act(() => restoreCanvasOwner(authority));
      await waitFor(() => {
        expect(canvas.canvasStreamCallbacks).toHaveLength(
          callbacksBeforeOwnerReturns + 1,
        );
      });
      const ownerCallbacks = canvas.canvasStreamCallbacks.at(-1);
      if (ownerCallbacks === undefined) {
        throw new Error("expected the returning owner's stream callback");
      }
      const ownerHandle = await waitForCanvasHandle(clickedNode, "owner");
      expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
      expect(ownerHandle.store.getState().snapshotLoaded).toBe(false);
      routeNewChatStreamsToRealPoolTransport();
      const ownerSnapshotText =
        "The owner snapshot wins the pool recovery race";
      if (ownerFirst) {
        deliverWindow(ownerCallbacks, ownerSnapshotText);
        expect(await screen.findByText(ownerSnapshotText)).not.toBeNull();
        expect(screen.queryByText("here is the change")).toBeNull();
      }

      act(() => poolB.acknowledgeOpen());
      await waitFor(() => expect(poolB.transport.session.isReady()).toBe(true));
      if (!ownerFirst) {
        await waitFor(() =>
          expect(poolB.peer.subscribeFrames.length).toBeGreaterThan(0),
        );
        const subscribe = poolB.peer.subscribeFrames.at(0);
        if (subscribe === undefined) {
          throw new Error("expected the replacement pool stream frame");
        }
        const replacementSnapshot = poolWindowSnapshot(
          "u-1",
          "The capable replacement stream opens",
          OWNER_NODE.hostId,
        );
        poolB.sendStreamFrame(subscribe.streamId, { ...replacementSnapshot });
        poolB.sendStreamFrame(subscribe.streamId, {
          ...poolWindowSkeleton(replacementSnapshot),
        });
        expect(
          await screen.findByText("The capable replacement stream opens"),
        ).not.toBeNull();
        if (ownerFatalBeforeSnapshot) {
          expect(poolB.peer.subscribeFrames.length).toBeGreaterThan(0);
          expect(
            screen.getByText("The capable replacement stream opens"),
          ).not.toBeNull();

          const failureId = poolFailureNotificationId(notificationIdsBefore);
          act(() =>
            useAppLocalNotificationsStore
              .getState()
              .markAsRead(failureId, Date.now()),
          );
          const notificationsBeforeOwnerFatal =
            useAppLocalNotificationsStore.getState();
          const idsBeforeOwnerFatal = [
            ...notificationsBeforeOwnerFatal.orderedIds,
          ];
          const rowsBeforeOwnerFatal = idsBeforeOwnerFatal.map((id) => ({
            ...notificationsBeforeOwnerFatal.byId[id],
          }));
          const unreadCountBeforeOwnerFatal =
            notificationsBeforeOwnerFatal.unreadCount;
          expect(
            notificationsBeforeOwnerFatal.byId[failureId].readAt,
          ).not.toBeNull();

          act(() =>
            ownerCallbacks.onConnectionStatus("open", null, null, null),
          );
          expect(ownerHandle.store.getState()).toMatchObject({
            connectionStatus: "open",
            snapshotLoaded: false,
          });
          expect(
            screen.getByText("The capable replacement stream opens"),
          ).not.toBeNull();
          act(() =>
            ownerCallbacks.onConnectionStatus(
              "closed",
              PRODUCER_CHAT_INVALID_FATAL,
              null,
              null,
            ),
          );
          expect(ownerHandle.store.getState().fatalClose).toMatchObject({
            code: "CHAT_INVALID",
            reason: PRODUCER_CHAT_INVALID_FATAL.details.reason,
          });

          const notificationsAfterOwnerFatal =
            useAppLocalNotificationsStore.getState();
          expect(notificationsAfterOwnerFatal.orderedIds).toEqual(
            idsBeforeOwnerFatal,
          );
          expect(
            notificationsAfterOwnerFatal.orderedIds.map(
              (id) => notificationsAfterOwnerFatal.byId[id],
            ),
          ).toEqual(rowsBeforeOwnerFatal);
          expect(notificationsAfterOwnerFatal.unreadCount).toBe(
            unreadCountBeforeOwnerFatal,
          );

          expect(
            await screen.findByText("The capable replacement stream opens"),
          ).not.toBeNull();
          expect(screen.queryByText(ownerSnapshotText)).toBeNull();
          expect(screen.queryByText("here is the change")).toBeNull();
          return;
        }
        deliverWindow(ownerCallbacks, ownerSnapshotText);
        expect(await screen.findByText(ownerSnapshotText)).not.toBeNull();
      }

      const ownerMessage = screen.getByText(ownerSnapshotText);
      const currentOwnerHandle = await waitForCanvasHandle(
        clickedNode,
        "owner",
      );
      expect(currentOwnerHandle.store.getState()).toMatchObject({
        connectionStatus: "open",
        snapshotLoaded: true,
        access: { ownerUserId: "u-1" },
      });
      expect(screen.queryByText(ownerSnapshotText)).toBe(ownerMessage);
      expect(screen.queryByText("here is the change")).toBeNull();
      expect(
        screen.queryByText("The capable replacement stream opens"),
      ).toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
        notificationIdsAfterRefusal,
      );
    },
  );
});
