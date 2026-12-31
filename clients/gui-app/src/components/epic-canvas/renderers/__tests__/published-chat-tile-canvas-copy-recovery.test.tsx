import {
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  fixtureState,
} from "./published-chat-tile-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { servingBehaviour } from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { chatSubscribeV17 } from "@traycer/protocol/host/agent/gui/contracts";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { handleHostIds } from "@/lib/registries/epic-session-registry";

installPublishedChatTileHooks(undefined);

describe("TabGroupView with the live and published chat renderers", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    canvasChatNode,
    createCanvasAuthority,
    currentPoolDirectoryEntry,
    deliverWindow,
    FATAL_INDEX_UNAVAILABLE,
    FATAL_OWNER_STORE_REFUSAL,
    installRealPoolTransportForFirstStream,
    installRecordingChatTransport,
    markCanvasOwnerDead,
    openCanvasChat,
    OWNER_NODE,
    renderCanvas,
    renegotiateCurrentPoolSession,
    restoreCanvasOwner,
    seedOwnerRecord,
    startDeferredPoolCopyRead,
    waitForCanvasHandle,
  } = canvas;

  it.each([
    { route: "proactively selected", refusesPoolStream: false },
    { route: "selected after a pool refusal", refusesPoolStream: true },
  ])(
    "retires the $route fallback after owner proof, including during owner retry",
    async ({ refusesPoolStream }) => {
      if (!refusesPoolStream) {
        await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
        installRealPoolTransportForFirstStream();
      }
      const authority = createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      const node = {
        ...OWNER_NODE,
        instanceId: refusesPoolStream
          ? "owner-proof-after-pool-refusal"
          : "owner-proof-after-proactive-copy",
      };
      openCanvasChat(node);
      const rendered = renderCanvas();
      await advanceLegendListTime(0);

      if (refusesPoolStream) {
        const poolHandle = await waitForCanvasHandle(node, "pool");
        const poolCallbacks = canvas.canvasStreamCallbacks.at(0);
        if (poolCallbacks === undefined) {
          throw new Error("expected the refused pool stream callback");
        }
        const poolHandshake = canvas.poolSessionFixtures
          .at(0)
          ?.currentHandshake();
        if (poolHandshake === null || poolHandshake === undefined) {
          throw new Error("expected the ready pool handshake for the refusal");
        }
        const onPoolStreamHandshake = poolCallbacks.onPoolStreamHandshake;
        if (onPoolStreamHandshake === undefined) {
          throw new Error("expected the pool handshake callback");
        }
        act(() => {
          onPoolStreamHandshake(poolHandshake);
          poolCallbacks.onConnectionStatus("open", null, null, null);
          poolCallbacks.onConnectionStatus(
            "closed",
            FATAL_INDEX_UNAVAILABLE,
            null,
            null,
          );
        });
        expect(poolHandle.store.getState().poolCopyRefusal).not.toBeNull();
      }

      expect(await screen.findByText("here is the change")).not.toBeNull();
      const callbacksBeforeOwnerReturns = canvas.canvasStreamCallbacks.length;

      act(() => restoreCanvasOwner(authority));

      expect(await screen.findByText("here is the change")).not.toBeNull();
      await waitFor(() => {
        expect(canvas.canvasStreamCallbacks).toHaveLength(
          callbacksBeforeOwnerReturns + 1,
        );
      });
      const ownerHandle = await waitForCanvasHandle(node, "owner");
      expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
      expect(ownerHandle.store.getState().snapshotLoaded).toBe(false);
      const ownerCallbacks = canvas.canvasStreamCallbacks.at(-1);
      if (ownerCallbacks === undefined) {
        throw new Error("expected the owner probe stream callback");
      }

      act(() => {
        ownerCallbacks.onConnectionStatus("open", null, null, null);
      });
      expect(await screen.findByText("here is the change")).not.toBeNull();
      act(() => {
        ownerCallbacks.onConnectionStatus(
          "closed",
          FATAL_INDEX_UNAVAILABLE,
          null,
          null,
        );
      });
      expect(ownerHandle.store.getState().fatalClose?.code).toBe(
        "CHAT_INDEX_UNAVAILABLE",
      );
      expect(await screen.findByText("here is the change")).not.toBeNull();
      const callbacksBeforeManualRetry = canvas.canvasStreamCallbacks.length;
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Retry",
        }),
      );
      await waitFor(() => {
        expect(canvas.canvasStreamCallbacks).toHaveLength(
          callbacksBeforeManualRetry + 1,
        );
      });
      const manualRetryCallbacks = canvas.canvasStreamCallbacks.at(-1);
      if (manualRetryCallbacks === undefined) {
        throw new Error("expected the manually retried owner stream callback");
      }
      act(() => {
        manualRetryCallbacks.onConnectionStatus("open", null, null, null);
      });
      expect(await screen.findByText("here is the change")).not.toBeNull();
      const { poolWindowSnapshot, poolWindowSkeleton } =
        await import("./published-chat-tile-test-support");
      const ownerSnapshotText =
        "The current owner snapshot proves this chat is live";
      const ownerSnapshot = poolWindowSnapshot(
        "u-1",
        ownerSnapshotText,
        node.hostId,
      );
      act(() => {
        manualRetryCallbacks.onWindowedSnapshot(ownerSnapshot);
        manualRetryCallbacks.onSkeletonChunk(poolWindowSkeleton(ownerSnapshot));
      });
      await waitFor(() => {
        const state = ownerHandle.store.getState();
        expect(state.snapshotLoaded).toBe(true);
        expect(state.transcriptBaselineEpoch).toBe(state.connectionEpoch);
      });
      expect(await screen.findByText(ownerSnapshotText)).not.toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
      expect(canvas.canvasStreamCallbacks).toHaveLength(
        callbacksBeforeOwnerReturns + 2,
      );

      const liveRoot = rendered.container.querySelector(
        `div[data-node-id="${OWNER_NODE.id}"]`,
      );
      if (liveRoot === null) {
        throw new Error("expected the mounted owner chat root");
      }
      expect(liveRoot.getAttribute("data-node-id")).toBe(OWNER_NODE.id);
      const callbacksBeforeRetry = canvas.canvasStreamCallbacks.length;
      act(() => ownerHandle.store.getState().retry());
      await waitFor(() => {
        expect(canvas.canvasStreamCallbacks).toHaveLength(
          callbacksBeforeRetry + 1,
        );
      });
      expect(
        rendered.container.querySelector(
          `div[data-node-id="${OWNER_NODE.id}"]`,
        ),
      ).toBe(liveRoot);
      expect(screen.queryByText("here is the change")).toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
      const retryCallbacks = canvas.canvasStreamCallbacks.at(-1);
      if (retryCallbacks === undefined) {
        throw new Error("expected the owner retry stream callback");
      }
      const retrySnapshotText = "The owner snapshot after retry stays live";
      deliverWindow(retryCallbacks, retrySnapshotText);
      expect(await screen.findByText(retrySnapshotText)).not.toBeNull();
      expect(
        rendered.container.querySelector(
          `div[data-node-id="${OWNER_NODE.id}"]`,
        ),
      ).toBe(liveRoot);
      expect(screen.queryByText("here is the change")).toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
    },
  );

  it("retries a failed owner upgrade from the held pool copy without replaying the send", async () => {
    const { poolWindowSnapshot, poolWindowSkeleton } =
      await import("./published-chat-tile-test-support");
    const { __setChatStreamClientFactoryForTests } =
      await import("@/lib/registries/chat-session-registry");
    const { requireTeamHostBinding } =
      await import("@/components/settings/environment/__tests__/team-configuration-test-support");
    const { publishTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    const { directory } = requireTeamHostBinding();
    const directoryMock = vi.mocked(directory);
    const readDirectory = directoryMock.findById.getMockImplementation();
    if (readDirectory === undefined) {
      throw new Error("expected the test directory");
    }
    let ownerVersion = "2.0.0";
    directoryMock.findById.mockImplementation((hostId) => {
      const entry = readDirectory(hostId);
      return hostId === OWNER_NODE.hostId && entry !== null
        ? { ...entry, version: ownerVersion }
        : entry;
    });
    onTestFinished(() => {
      directoryMock.findById.mockImplementation(readDirectory);
    });

    type ClientFrame =
      import("@traycer/protocol/host/agent/gui/subscribe").ChatSubscribeClientFrame;
    const sent: ClientFrame[] = [];
    __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
      canvas.canvasStreamCallbacks.push(callbacks);
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    });
    const latestStream = () => {
      const callbacks = canvas.canvasStreamCallbacks.at(-1);
      if (callbacks === undefined) {
        throw new Error("expected a canvas chat stream");
      }
      return callbacks;
    };
    const authority = createCanvasAuthority("ready");
    await clearChatPartCache(undefined);
    const node = {
      ...OWNER_NODE,
      instanceId: "failed-owner-upgrade-pool-copy",
    };
    openCanvasChat(node);
    renderCanvas();
    const owner = await waitForCanvasHandle(node, "owner");
    const initialStream = latestStream();
    const initial = poolWindowSnapshot(
      "u-1",
      "Before owner outage",
      node.hostId,
    );
    act(() => {
      initialStream.onConnectionStatus("open", null, null, null);
      initialStream.onWindowedSnapshot({
        ...initial,
        snapshot: {
          ...initial.snapshot,
          access: { ...initial.snapshot.access, canAct: true },
        },
      });
      initialStream.onSkeletonChunk(poolWindowSkeleton(initial));
    });
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Send awaiting an acknowledgement" }],
        },
      ],
    };
    act(() => {
      owner.store.getState().sendMessage({
        content: sendable(content),
        sender: { type: "user", userId: "u-1" },
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-live",
          permissionMode: "full_access",
          reasoningEffort: "low",
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content, browserAnnotations: [] },
      });
    });
    const originalSend = sent.find((frame) => frame.kind === "send");
    if (originalSend === undefined) throw new Error("expected the owner send");
    act(() => {
      initialStream.onConnectionStatus("reconnecting", null, null, null);
      markCanvasOwnerDead(authority);
      publishTestSelectionAuthority(authority.authority.engine);
    });
    const pool = await waitForCanvasHandle(node, "pool");
    const poolStream = latestStream();
    const poolHandshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
    if (poolHandshake === null || poolHandshake === undefined) {
      throw new Error("expected the ready pool handshake for the refusal");
    }
    act(() => {
      poolStream.onPoolStreamHandshake?.(poolHandshake);
      poolStream.onConnectionStatus("open", null, null, null);
      poolStream.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(pool.store.getState().poolCopyRefusal).not.toBeNull();
    expect(await screen.findByText("here is the change")).not.toBeNull();

    act(() => restoreCanvasOwner(authority));
    expect(await waitForCanvasHandle(node, "owner")).toBe(owner);
    act(() => {
      initialStream.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    expect(owner.store.getState().fatalClose?.code).toBe(
      "HOST_OLDER_THAN_DATA",
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    const beforeUpgrade = canvas.canvasStreamCallbacks.length;
    act(() => {
      ownerVersion = "2.1.0";
      canvas.setPoolDirectoryEntryForTest?.(currentPoolDirectoryEntry());
    });
    await waitFor(() =>
      expect(canvas.canvasStreamCallbacks).toHaveLength(beforeUpgrade + 1),
    );
    act(() => {
      latestStream().onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(owner.store.getState().fatalClose?.code).toBe(
      "CHAT_INDEX_UNAVAILABLE",
    );
    expect(screen.getByText("here is the change")).not.toBeNull();
    const beforeRetry = canvas.canvasStreamCallbacks.length;
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(canvas.canvasStreamCallbacks).toHaveLength(beforeRetry + 1),
    );
    expect(screen.getByText("here is the change")).not.toBeNull();
    expect(owner.store.getState().pendingUserMessages).toHaveLength(1);

    const proofText = "Owner proof after manual retry";
    const proof = poolWindowSnapshot("u-1", proofText, node.hostId);
    const recovered = {
      ...proof,
      snapshot: {
        ...proof.snapshot,
        transcriptEpoch: 2,
        rowCount: 2,
        tail: {
          ...proof.snapshot.tail,
          messages: [
            ...proof.snapshot.tail.messages,
            {
              role: "user" as const,
              messageId: originalSend.messageId,
              sender: originalSend.sender,
              message: {
                kind: "user" as const,
                content: originalSend.content,
                browserAnnotations: originalSend.browserAnnotations,
              },
              timestamp: 2,
              sessionAnchor: null,
            },
          ],
        },
      },
    };
    const retryStream = latestStream();
    const skeleton = poolWindowSkeleton(recovered);
    act(() => {
      retryStream.onConnectionStatus("open", null, null, null);
      retryStream.onWindowedSnapshot(recovered);
      retryStream.onSkeletonChunk({
        ...skeleton,
        chunk: { ...skeleton.chunk, epoch: 2 },
      });
    });
    expect(await screen.findByText(proofText)).not.toBeNull();
    expect(screen.queryByText("here is the change")).toBeNull();
    const state = owner.store.getState();
    expect(state.transcriptBaselineEpoch).toBe(state.connectionEpoch);
    expect(state.pendingUserMessages).toHaveLength(0);
    expect(sent.filter((frame) => frame.kind === "send")).toEqual([
      originalSend,
    ]);
    expect(canvas.canvasStreamCallbacks).toHaveLength(beforeRetry + 1);
  });

  it("recovers an evicted chat on its ready computer when the pool cannot serve its index", async () => {
    createCanvasAuthority("ready");
    handleHostIds.set(canvas.session, OWNER_NODE.hostId);
    seedOwnerRecord("u-1", OWNER_NODE.hostId);
    canvas.session.store.setState({
      evictedChatIds: new Set([OWNER_NODE.id]),
    });
    const serving = {
      ownerHostId: OWNER_NODE.hostId,
      state: "at-rest",
      catchingUp: null,
    } as const;
    canvas.canvasServingWitness = {
      ...canvas.poolAtRestWitness,
      servingFor: () => serving,
    };
    await clearChatPartCache(undefined);
    const node = {
      id: OWNER_NODE.id,
      hostId: OWNER_NODE.hostId,
      name: OWNER_NODE.name,
      type: "chat",
      instanceId: "untagged-evicted-chat-pool-refusal",
    } as const;
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    // The tile tags itself with the owner on record, so the pool's session is its own.
    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_HOST_ID);
    const poolCallbacks = canvas.canvasStreamCallbacks.at(0);
    const poolHandshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
    if (
      poolCallbacks === undefined ||
      poolHandshake === null ||
      poolHandshake === undefined
    ) {
      throw new Error("expected the pool stream and its ready handshake");
    }
    act(() => {
      poolCallbacks.onPoolStreamHandshake?.(poolHandshake);
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(poolHandle.store.getState().poolCopyRefusal).not.toBeNull();
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const ownerHandle = await waitForCanvasHandle(node, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
    const ownerCallbacks = canvas.canvasStreamCallbacks.at(1);
    if (ownerCallbacks === undefined) {
      throw new Error("expected the automatic owner stream");
    }
    const ownerText = "The owner snapshot restores the untagged chat";
    deliverWindow(ownerCallbacks, ownerText);
    expect(await screen.findByText(ownerText)).not.toBeNull();
    expect(screen.queryByText("here is the change")).toBeNull();
  });

  it("does not report a computer owner probe failure before the copy is adopted", async () => {
    const pending = await startDeferredPoolCopyRead(
      "owner-probe-fails-before-adoption",
      "pool",
    );
    const fixture = fixtureState.cloudResolverFixture;
    if (fixture === null) {
      throw new Error("expected the published chat fixture");
    }
    pending.deferred.resolve(servingBehaviour(fixture).resolve());
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const notificationIdsBeforeOwnerProbe = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];

    installRecordingChatTransport();
    act(() => restoreCanvasOwner(pending.authority));
    await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(1));
    const node = canvasChatNode(OWNER_NODE.id);
    if (node === null) throw new Error("expected the clicked live tile");
    const ownerHandle = await waitForCanvasHandle(node, "owner");
    const ownerCallbacks = canvas.canvasStreamCallbacks.at(0);
    if (ownerCallbacks === undefined) {
      throw new Error("expected the computer owner probe stream callback");
    }
    act(() => {
      ownerCallbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    await waitFor(() => {
      expect(ownerHandle.store.getState().fatalClose?.code).toBe(
        "HOST_OLDER_THAN_DATA",
      );
    });
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBeforeOwnerProbe,
    );
    expect(await screen.findByText("here is the change")).not.toBeNull();
  });
});
