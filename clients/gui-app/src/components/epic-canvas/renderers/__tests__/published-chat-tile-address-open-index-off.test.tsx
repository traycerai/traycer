import {
  cloudResolverRequests,
  fixtureState,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
} from "./published-chat-tile-test-support";

import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { chatSubscribeV18 } from "@traycer/protocol/host/agent/gui/contracts";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  placeChatOpenTile,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";

installPublishedChatTileHooks(undefined);

const FATAL_REASON_OFF = "off";
const LIVE_TEXT = "The live window after the retry";
const FATAL_TITLE = "This bot could not be opened.";
const PUBLIC_ID = "agt-public-1";

/**
 * A chip in another task names this agent: the same expectation filing and
 * guarded placement `use-agent-address-open` performs. The route focus
 * request's harness mocks the whole host, so this one files and places with
 * the production functions the focus request calls.
 */
describe("an open by address whose pool close is CHAT_INDEX_UNAVAILABLE", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    canvasChatNode,
    createCanvasAuthority,
    deliverWindow,
    REMOTE_POOL_INCOMPATIBLE_DETAILS,
    OWNER_NODE,
    renderCanvas,
    renegotiateCurrentPoolSession,
    TAB_ID,
    TASK_ID,
    waitForCanvasHandle,
  } = canvas;

  const address = {
    epicId: TASK_ID,
    chatId: OWNER_NODE.id,
    hostId: OWNER_NODE.hostId,
  };

  // A chip's tile carries no owner tag until its read confirms the open.
  const { ownerUserId: _tag, ...untaggedOwnerNode } = OWNER_NODE;

  function placeByAddress(instanceId: string) {
    const expected = { ownerUserId: "u-1", publicId: PUBLIC_ID };
    const filing = installChatOpenExpectation(address, expected, PUBLIC_ID);
    if (filing.kind !== "filed") throw new Error("expected a fresh filing");
    onTestFinished(() => __resetChatOpenExpectationsForTests());
    const authority = chatPlacementAuthority({
      address,
      token: filing.token,
      ownerUserId: expected.ownerUserId,
      focusOnly: false,
      checkDestination: () => true,
    });
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
    store.ensureEmptyPaneInTab(TAB_ID);
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.activePaneId;
    if (paneId === null || paneId === undefined) {
      throw new Error("expected an active pane");
    }
    const { placement } = placeChatOpenTile(filing, () =>
      store.placeTileInPaneFromSource(
        TAB_ID,
        paneId,
        { ...untaggedOwnerNode, instanceId },
        { mode: "permanent", index: null, source: "direct_ui", authority },
      ),
    );
    if (placement.kind !== "created") throw new Error("expected a new tile");
    return { instanceId: placement.instanceId, expected };
  }

  /** Mount the placed tile and have the pool close its stream with `fatal`. */
  async function openAndClose(instanceId: string, fatal: StreamCloseReason) {
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const placed = placeByAddress(instanceId);
    renderCanvas();
    await advanceLegendListTime(0);
    const node = canvasChatNode(OWNER_NODE.id);
    if (node === null) throw new Error("expected the placed tile");
    const pool = await waitForCanvasHandle(node, "pool");
    expect(pool.servingHostId).toBe(POOL_ID);
    const callbacks = canvas.canvasStreamCallbacks.at(-1);
    if (callbacks === undefined) throw new Error("expected the chat stream");
    const handshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
    const onHandshake = callbacks.onPoolStreamHandshake;
    if (
      handshake === null ||
      handshake === undefined ||
      onHandshake === undefined
    ) {
      throw new Error("expected the pool stream and its handshake");
    }
    act(() => {
      onHandshake(handshake);
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onConnectionStatus("closed", fatal, null, null);
    });
    return { ...placed, node, pool, callbacks };
  }

  const INDEX_OFF: StreamCloseReason = {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "CHAT_INDEX_UNAVAILABLE",
      reason: FATAL_REASON_OFF,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };

  // No upgrade guidance, so the generic fatal surface is the one drawn.
  const INCOMPATIBLE_CLOSE: StreamCloseReason = {
    kind: "fatalError",
    signInVerdict: null,
    details: { ...REMOTE_POOL_INCOMPATIBLE_DETAILS, upgradeGuidance: null },
  };

  /** A fresh pool handshake retries the tile's stream; the retried stream. */
  async function retryPoolStream(): Promise<ChatStreamCallbacks> {
    const streamsBeforeRetry = canvas.canvasStreamCallbacks.length;
    await renegotiateCurrentPoolSession(chatSubscribeV18.schemaVersion);
    await advanceLegendListTime(0);
    return waitFor(() => {
      expect(canvas.canvasStreamCallbacks).toHaveLength(streamsBeforeRetry + 1);
      const retried = canvas.canvasStreamCallbacks.at(-1);
      if (retried === undefined) throw new Error("expected the retried stream");
      return retried;
    });
  }

  it("shows the published transcript read at the expectation's owner, with no fatal tile", async () => {
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    const { pool } = await openAndClose("address-open-index-off", INDEX_OFF);
    expect(pool.store.getState().fatalClose).toMatchObject({
      code: "CHAT_INDEX_UNAVAILABLE",
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });
    expect(screen.queryByText(FATAL_TITLE)).toBeNull();
    expect(screen.queryByText(FATAL_REASON_OFF)).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it("refuses a copy whose head is at another owner and shows no transcript", async () => {
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    fixtureState.cloudResolverOwnerUserId = "different-owner";
    await openAndClose("address-open-index-off-identity", INDEX_OFF);
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "This bot could not be identified",
      ),
    );
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });
    expect(screen.queryByText("here is the change")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it("takes over from the copy when the retried stream delivers the expected window, never showing the fatal tile between", async () => {
    const { pool, instanceId, expected } = await openAndClose(
      "address-open-index-off-takeover",
      INDEX_OFF,
    );
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const streamsBeforeRetry = canvas.canvasStreamCallbacks.length;
    expect(readChatOpenExpectation(address)?.expected).toEqual(expected);

    const retried = await retryPoolStream();
    expect(pool.store.getState().fatalClose).toBeNull();
    expect(screen.queryByText(FATAL_TITLE)).toBeNull();
    expect(screen.queryByText(FATAL_REASON_OFF)).toBeNull();
    expect(screen.queryByText("here is the change")).not.toBeNull();

    const deliverLive = (callbacks: ChatStreamCallbacks) => {
      const handshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
      const onHandshake = callbacks.onPoolStreamHandshake;
      if (
        handshake === null ||
        handshake === undefined ||
        onHandshake === undefined
      ) {
        throw new Error("expected the fresh pool handshake");
      }
      act(() => onHandshake(handshake));
      deliverWindow(callbacks, LIVE_TEXT);
    };
    deliverLive(retried);

    // The matching window confirms the open: the tile is tagged with the
    // owner, which re-keys its session onto a stream of its own.
    await waitFor(() =>
      expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
        instanceId,
        ownerUserId: "u-1",
      }),
    );
    expect(screen.queryByText(FATAL_TITLE)).toBeNull();
    await waitFor(() =>
      expect(canvas.canvasStreamCallbacks).toHaveLength(streamsBeforeRetry + 2),
    );
    const confirmedNode = canvasChatNode(OWNER_NODE.id);
    if (confirmedNode === null) throw new Error("expected the confirmed tile");
    const confirmedPool = await waitForCanvasHandle(confirmedNode, "pool");
    const confirmed = canvas.canvasStreamCallbacks.at(-1);
    if (confirmed === undefined)
      throw new Error("expected the confirmed stream");
    deliverLive(confirmed);
    expect(await screen.findByText(LIVE_TEXT)).not.toBeNull();
    expect(screen.queryByText("here is the change")).toBeNull();
    expect(screen.queryByText(FATAL_TITLE)).toBeNull();
    expect(confirmedPool.store.getState()).toMatchObject({
      snapshotLoaded: true,
      access: { ownerUserId: "u-1" },
    });
  });

  it("keeps the fatal tile and shows no transcript for a non-index close", async () => {
    await openAndClose("address-open-incompatible", INCOMPATIBLE_CLOSE);
    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
    expect(await screen.findByText(FATAL_TITLE)).not.toBeNull();
    expect(screen.queryByText("here is the change")).toBeNull();
    expect(cloudResolverRequests).toHaveLength(0);
  });

  it("keeps the identity-checked copy when the still-unconfirmed open's retried stream closes with another fatal", async () => {
    const { pool } = await openAndClose(
      "address-open-index-off-later-close",
      INDEX_OFF,
    );
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const retried = await retryPoolStream();
    act(() =>
      retried.onConnectionStatus("closed", INCOMPATIBLE_CLOSE, null, null),
    );
    expect(pool.store.getState().fatalClose?.code).toBe("INCOMPATIBLE");
    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
    expect(screen.queryByText("here is the change")).not.toBeNull();
    expect(screen.queryByText(FATAL_TITLE)).toBeNull();
  });
});
