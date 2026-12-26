import type { DeferredCloudChatHead } from "@/components/epic-canvas/renderers/__tests__/published-chat-tile-test-support";
import {
  cloudPartRequests,
  cloudResolverRequests,
  environments,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
  fixtureState,
  mockUseHostReachability,
  poolWindowSkeleton,
  poolWindowSnapshot,
  runtime,
  sandboxSurface,
} from "./published-chat-tile-test-support";

import {
  assistantMessage,
  DEFAULT_PUBLISH,
  publishCloudChat,
  servingBehaviour,
  userMessage,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import {
  closeTileInTab,
  SPEC_A,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  chatSubscribeV17,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/contracts";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type { JsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { isEpicParked } from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { __setAgentActivityPlaneAnsweringForTests } from "@/stores/agent-activity-store";

import { publishTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

installPublishedChatTileHooks(undefined);

/** A completed tool call on a published copy; `overrides` sets the stamp under test. */
function publishedToolCall(blockId: string, overrides: JsonObject): JsonObject {
  return {
    type: "tool_call",
    blockId,
    parentBlockId: null,
    status: "completed",
    timestamp: 10,
    toolName: "report_feedback",
    inputSummary: "report_feedback",
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    startedAt: 10,
    endedAt: 10,
    imageResults: [],
    ...overrides,
  };
}

const PENDING_FEEDBACK_DRAFT: JsonObject = {
  category: "tool_problem",
  toolName: "traycer_run_shell",
  goal: "Restart a shell with a new working directory.",
  observed: "The process kept the old directory.",
  suggestion: null,
  suggestDiagnostics: false,
  state: "pending",
  decidedAt: null,
  failureReason: null,
};

async function publishCohort(blocks: readonly JsonObject[]): Promise<void> {
  fixtureState.cloudResolverFixture = await publishCloudChat({
    ...DEFAULT_PUBLISH,
    cohorts: [[userMessage("m-user"), assistantMessage("m-blocks", blocks)]],
  });
}

/** A jump to the published answer, for the tab `tab`. */
function parkJumpForTab(tab: EpicCanvasTileRef): void {
  useChatTranscriptJumpStore.getState().requestTileJump(tab.instanceId, {
    kind: "message",
    messageId: "m-assistant",
  });
}

/** The tabs a jump waits for, by the instance ids of their tiles. */
function tabsWaiting(): ReadonlyArray<string> {
  return Object.keys(useChatTranscriptJumpStore.getState().requestsByTab);
}

/** The row the reader has been taken to, if any. */
function landedRow(): Element | null {
  return document.querySelector('[data-navigation-highlighted="true"]');
}

/** Nothing is left to jump, and the reader is on the row that reads `text`. */
async function expectLandedOn(text: string): Promise<void> {
  await waitFor(() => expect(tabsWaiting()).toEqual([]));
  await waitFor(() => expect(landedRow()?.textContent).toContain(text));
}

describe("TabGroupView with the live and published chat renderers", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    canvasChatNode,
    canvasHandle,
    createCanvasAuthority,
    deliverWindow,
    expectOnePoolFailureNotification,
    FATAL_INDEX_UNAVAILABLE,
    FATAL_OWNER_STORE_REFUSAL,
    installRealPoolChatTransport,
    installRealPoolTransportForFirstStream,
    installRecordingChatTransport,
    markCanvasOwnerDead,
    mountPoolSession,
    openCanvasChat,
    OWNER_NODE,
    publishedCanvasChat,
    renderCanvas,
    renderCanvasWithCloudChatRow,
    renegotiateCurrentPoolSession,
    restoreCanvasOwner,
    retirePoolSessionFixtures,
    seedOwnerRecord,
    startDeferredPoolCopyRead,
    TAB_ID,
    TASK_ID,
    waitForCanvasHandle,
  } = canvas;

  it("keeps the live pool stream when a real cloud chat press sees negotiated chat.subscribe 1.8", async () => {
    installRealPoolChatTransport();
    createCanvasAuthority("dead");
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);

    fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));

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
      throw new Error("expected the cloud chat press to persist a live tile");
    }
    const livePool = await waitForCanvasHandle(clickedNode, "pool");
    expect(livePool.servingHostId).toBe(POOL_ID);
    expect(canvas.canvasStreamCallbacks).toHaveLength(1);
    const poolFixture = canvas.poolSessionFixtures.at(0);
    if (poolFixture === undefined) {
      throw new Error("expected the ready V18 pool fixture");
    }
    await waitFor(() =>
      expect(poolFixture.peer.subscribeFrames).toHaveLength(1),
    );
    const subscribe = poolFixture.peer.subscribeFrames.at(0);
    if (subscribe === undefined) {
      throw new Error("expected the live pool chat.subscribe frame");
    }
    const snapshot = poolWindowSnapshot(
      "u-1",
      "Live pool stream from row click",
      OWNER_NODE.hostId,
    );
    poolFixture.sendStreamFrame(subscribe.streamId, { ...snapshot });
    poolFixture.sendStreamFrame(subscribe.streamId, {
      ...poolWindowSkeleton(snapshot),
    });
    expect(
      await screen.findByText("Live pool stream from row click"),
    ).not.toBeNull();
    expect(cloudResolverRequests).toEqual([]);
    expect(cloudPartRequests).toEqual([]);
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("resumes from a capable re-handshake on the same RemoteSession after retaining the copy", async () => {
    retirePoolSessionFixtures();
    const entry = poolHostDirectoryEntry(
      "wss://pool-rehandshake.test/v1/session",
    );
    if (entry === null) throw new Error("pool re-handshake entry must build");
    act(() => canvas.setPoolDirectoryEntryForTest?.(entry));
    const pool = mountPoolSession(
      entry,
      chatSubscribeV17.schemaVersion,
      "durable",
      false,
    );
    installRealPoolChatTransport();
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    await clearChatPartCache(undefined);
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));

    const node = await waitFor(() => {
      const clickedNode = canvasChatNode(OWNER_NODE.id);
      expect(clickedNode).not.toBeNull();
      return clickedNode;
    });
    if (node === null) throw new Error("expected the clicked live chat tile");
    const initialHandle = await waitForCanvasHandle(node, "pool");
    await waitFor(() => expect(pool.peer.opens).toHaveLength(1));
    expect(pool.currentHandshake()).toBeNull();
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(initialHandle.store.getState().fatalClose?.code).toBe(
        "INCOMPATIBLE",
      );
      expect(initialHandle.store.getState().poolCopyRefusal).not.toBeNull();
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const refusalReason = initialHandle.store.getState().fatalClose?.reason;
    expectOnePoolFailureNotification(notificationIdsBefore, refusalReason);
    const notificationIdsAfterRefusal = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    const session = pool.transport.session;
    const refusedHandshake = pool.currentHandshake();
    expect(refusedHandshake?.get("chat.subscribe")).toBeUndefined();
    expect(pool.peer.subscribeFrames).toHaveLength(0);

    pool.setChatSubscribeVersion(chatSubscribeV18.schemaVersion);
    pool.dropLive();
    await waitFor(() => expect(pool.peer.opens).toHaveLength(2));
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(session.isReady()).toBe(true);
      expect(pool.currentHandshake()).not.toBeNull();
      expect(pool.currentHandshake()).not.toBe(refusedHandshake);
      expect(pool.currentHandshake()?.get("chat.subscribe")).toEqual(
        chatSubscribeV18.schemaVersion,
      );
    });
    await waitFor(() => expect(pool.peer.subscribeFrames).toHaveLength(1));
    const subscribe = pool.peer.subscribeFrames.at(0);
    if (subscribe === undefined) {
      throw new Error("expected the renewed pool stream subscribe");
    }
    const snapshot = poolWindowSnapshot(
      "u-1",
      "The same pool session is live after re-handshake",
      OWNER_NODE.hostId,
    );
    pool.sendStreamFrame(subscribe.streamId, { ...snapshot });
    pool.sendStreamFrame(subscribe.streamId, {
      ...poolWindowSkeleton(snapshot),
    });
    expect(
      await screen.findByText(
        "The same pool session is live after re-handshake",
      ),
    ).not.toBeNull();
    expect(pool.transport.session).toBe(session);
    expect(pool.peer.subscribeFrames).toHaveLength(1);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsAfterRefusal,
    );
  });

  it("restores an unscoped live tile through the pool copy using the owner from the projection", async () => {
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    await clearChatPartCache(undefined);
    const savedLegacyNode: EpicCanvasTileRef = {
      id: OWNER_NODE.id,
      instanceId: "restored-unscoped-live-pool-chat",
      type: "chat",
      name: OWNER_NODE.name,
      hostId: OWNER_NODE.hostId,
    };
    seedOwnerRecord("u-1", OWNER_NODE.hostId);
    canvas.session.store.setState({
      evictedChatIds: new Set([OWNER_NODE.id]),
    });
    openCanvasChat(savedLegacyNode);
    renderCanvas();

    expect(canvasChatNode(savedLegacyNode.id)).toMatchObject({
      type: "chat",
      instanceId: savedLegacyNode.instanceId,
    });
    await waitFor(() => {
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      });
    });
    await waitFor(() => expect(cloudPartRequests.length).toBeGreaterThan(0));
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(canvas.canvasStreamCallbacks).toHaveLength(0);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it.each([
    { method: "epic.resolveCloudChatHead", reader: POOL_ID, kind: "pool" },
    { method: "epic.readCloudChatPart", reader: POOL_ID, kind: "pool" },
    { method: "epic.resolveCloudChatHead", reader: "host-1", kind: "computer" },
  ] as const)(
    "keeps the $kind unsupported $method read on its existing notice copy",
    async ({ method, reader, kind }) => {
      fixtureState.cloudReadUnsupportedMethod = method;
      createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      const node = publishedCanvasChat(reader);
      openCanvasChat(node);
      renderCanvas();

      const expectedTitle =
        kind === "pool"
          ? "Could not reach the cloud"
          : "This device's Traycer is too old to read published agents";
      expect(await screen.findByText(expectedTitle)).not.toBeNull();
      const failedRead = runtime.messenger?.calls.find(
        (call) => call.method === method,
      );
      expect(failedRead).toBeDefined();
      expect(failedRead?.authority.endpoint.hostId).toBe(reader);
      if (method === "epic.resolveCloudChatHead") {
        expect(cloudResolverRequests).toContainEqual({
          taskId: TASK_ID,
          chatId: OWNER_NODE.id,
          ownerUserId: "u-1",
        });
      } else {
        expect(cloudPartRequests).not.toEqual([]);
      }
      if (kind === "pool") {
        expect(
          await screen.findByText(
            "The published copy could not be fetched. Check your connection and reopen this bot.",
          ),
        ).not.toBeNull();
        expect(
          screen.queryByText(
            "This device's Traycer is too old to read published agents",
          ),
        ).toBeNull();
      }
    },
  );

  it.each([
    { outcome: "matching owner", resolverOwnerUserId: null },
    { outcome: "different owner", resolverOwnerUserId: "different-owner" },
  ])(
    "replaces an already loaded pool window with the whole-copy result for a $outcome",
    async ({ resolverOwnerUserId }) => {
      createCanvasAuthority("dead");
      const node = { ...OWNER_NODE, instanceId: "loaded-pool-instance" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      const loadedPool = await waitForCanvasHandle(node, "pool");
      expect(loadedPool.servingHostId).toBe(POOL_ID);
      const loadedCallbacks = canvas.canvasStreamCallbacks[0];
      deliverWindow(loadedCallbacks, "Loaded pool window before off-switch");
      expect(loadedPool.store.getState()).toMatchObject({
        connectionStatus: "open",
        snapshotLoaded: true,
        access: { ownerUserId: "u-1" },
      });
      await advanceLegendListTime(0);

      expect(screen.getByTestId("chat-tile")).not.toBeNull();

      await waitFor(() =>
        expect(document.body.textContent).toContain(
          "Loaded pool window before off-switch",
        ),
      );
      seedOwnerRecord(
        "projection-owner-after-loaded-window",
        OWNER_NODE.hostId,
      );
      await advanceLegendListTime(0);
      expect(document.body.textContent).toContain(
        "Loaded pool window before off-switch",
      );
      fixtureState.cloudResolverOwnerUserId = resolverOwnerUserId;
      act(() => {
        loadedCallbacks.onConnectionStatus(
          "closed",
          FATAL_INDEX_UNAVAILABLE,
          null,
          null,
        );
      });
      await waitFor(() =>
        expect(cloudResolverRequests).toContainEqual({
          taskId: TASK_ID,
          chatId: OWNER_NODE.id,
          ownerUserId: "u-1",
        }),
      );
      if (resolverOwnerUserId === null) {
        expect(await screen.findByText("here is the change")).not.toBeNull();
        expect(
          screen.queryByText(
            /^This (agent|bot|thread) could not be identified$/,
          ),
        ).toBeNull();
      } else {
        expect(
          await screen.findByText("This bot could not be identified"),
        ).not.toBeNull();
        expect(screen.queryByText("here is the change")).toBeNull();
      }
      expect(
        screen.queryByText("Loaded pool window before off-switch"),
      ).toBeNull();
    },
  );

  it("renders the whole copy after the ready owner refuses before any pool subscription", async () => {
    createCanvasAuthority("ready");
    const node = { ...OWNER_NODE, instanceId: "ready-owner-refusal" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const ownerHandle = await waitForCanvasHandle(node, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
    expect(canvas.canvasStreamCallbacks).toHaveLength(1);
    const ownerCallbacks = canvas.canvasStreamCallbacks[0];
    act(() => {
      ownerCallbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    expect(ownerHandle.store.getState().fatalClose).toMatchObject({
      code: "HOST_OLDER_THAN_DATA",
    });

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(canvas.canvasStreamCallbacks).toHaveLength(1);
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });
  });

  /** The tab on the pool view, its owner then back and refusing its store. */
  async function showRefusedOwnersCopy(
    node: EpicCanvasTileRef,
    restoreOwner: () => void,
  ): Promise<void> {
    await advanceLegendListTime(0);
    await waitForCanvasHandle(node, "pool");
    act(() => {
      canvas.canvasStreamCallbacks[0].onConnectionStatus(
        "open",
        null,
        null,
        null,
      );
    });
    act(restoreOwner);
    await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(2));
    await waitForCanvasHandle(node, "owner");
    act(() => {
      canvas.canvasStreamCallbacks[1].onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
  }

  it.each(["before the canvas renders", "while the copy shows"] as const)(
    "lands a jump parked for the tab %s in the copy it shows",
    async (when) => {
      const authority = createCanvasAuthority("dead");
      const node = { ...OWNER_NODE, instanceId: "jumped-owner-refusal" };
      openCanvasChat(node);
      if (when === "before the canvas renders") {
        parkJumpForTab(node);
        expect(tabsWaiting()).toEqual([node.instanceId]);
      }
      renderCanvas();
      await showRefusedOwnersCopy(node, () => restoreCanvasOwner(authority));

      if (when === "while the copy shows") {
        act(() => parkJumpForTab(node));
      }
      await advanceLegendListTime(0);

      await expectLandedOn("here is the change");
    },
  );

  it("leaves a jump for the whole chat under the owner's host", async () => {
    const authority = createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "chat-wide-owner-refusal" };
    openCanvasChat(node);
    renderCanvas();
    await showRefusedOwnersCopy(node, () => restoreCanvasOwner(authority));

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump(node.hostId, node.id, {
        kind: "message",
        messageId: "m-assistant",
      });
    });
    await advanceLegendListTime(0);

    expect(tabsWaiting()).toEqual([]);
    expect(
      Object.keys(useChatTranscriptJumpStore.getState().requestsByChatId),
    ).toEqual([chatTranscriptJumpKey(node.hostId, node.id)]);
  });

  function answerCopyRead(deferred: DeferredCloudChatHead): void {
    const fixture = fixtureState.cloudResolverFixture;
    if (fixture === null) throw new Error("expected the published fixture");
    act(() => deferred.resolve(servingBehaviour(fixture).resolve()));
  }

  it("lands a jump in the copy after the tab is renamed while the copy loads", async () => {
    const pending = await startDeferredPoolCopyRead("renamed-while-loading");
    const tab = canvasChatNode(OWNER_NODE.id);
    if (tab === null) throw new Error("expected the clicked chat tab");
    act(() => parkJumpForTab(tab));

    act(() => {
      useEpicCanvasStore
        .getState()
        .renameArtifactInTab(TAB_ID, tab.id, "Renamed chat", tab.hostId);
    });
    await advanceLegendListTime(0);
    expect(tabsWaiting()).toEqual([tab.instanceId]);
    answerCopyRead(pending.deferred);
    await advanceLegendListTime(0);

    await expectLandedOn("here is the change");
  });

  it("lands a jump parked while the copy loads in the chat of the owner who returns first", async () => {
    const pending = await startDeferredPoolCopyRead("owner-back-while-loading");
    const tab = canvasChatNode(OWNER_NODE.id);
    if (tab === null) throw new Error("expected the clicked chat tab");
    act(() => {
      useChatTranscriptJumpStore.getState().requestTileJump(tab.instanceId, {
        kind: "message",
        messageId: "pool-window-row",
      });
    });
    expect(tabsWaiting()).toEqual([tab.instanceId]);

    installRecordingChatTransport();
    act(() => restoreCanvasOwner(pending.authority));
    await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(1));
    await waitForCanvasHandle(tab, "owner");
    deliverWindow(canvas.canvasStreamCallbacks[0], "The owner is back");
    await advanceLegendListTime(0);

    await expectLandedOn("The owner is back");
  });

  /** The clicked chat tab, its copy still being read, a jump parked for it. */
  async function parkWhileCopyLoads(instanceId: string) {
    const pending = await startDeferredPoolCopyRead(instanceId);
    const tab = canvasChatNode(OWNER_NODE.id);
    if (tab === null) throw new Error("expected the clicked chat tab");
    act(() => parkJumpForTab(tab));
    expect(tabsWaiting()).toEqual([tab.instanceId]);
    return { pending, tab };
  }

  /** Answers the copy's read, and waits as long as a landing takes. */
  async function answerAndShowCopy(
    deferred: DeferredCloudChatHead,
  ): Promise<void> {
    answerCopyRead(deferred);
    await advanceLegendListTime(0);
    expect(await screen.findByText("here is the change")).not.toBeNull();
    await advanceLegendListTime(0);
  }

  it("lands a jump once the copy is read, the tab having been left and come back to", async () => {
    const { pending, tab } = await parkWhileCopyLoads("left-while-loading");

    act(() => {
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, SPEC_A);
    });
    await advanceLegendListTime(0);
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.activePaneId;
    if (paneId === undefined || paneId === null) throw new Error("no pane");
    act(() => {
      useEpicCanvasStore
        .getState()
        .setActiveTileTab(TAB_ID, paneId, tab.instanceId);
    });
    await advanceLegendListTime(0);
    await answerAndShowCopy(pending.deferred);

    await expectLandedOn("here is the change");
  });

  it("forgets a jump when its tile is closed before the copy is read", async () => {
    const { pending, tab } = await parkWhileCopyLoads("closed-while-loading");

    act(() => {
      // An emptied pane would need the app's command palette.
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, SPEC_A);
      closeTileInTab(TAB_ID, tab.instanceId);
    });
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));
    await advanceLegendListTime(0);
    expect(canvasChatNode(OWNER_NODE.id)?.instanceId).not.toBe(tab.instanceId);
    await answerAndShowCopy(pending.deferred);

    expect(landedRow()).toBeNull();
    expect(tabsWaiting()).toEqual([]);
  });

  it("forgets a jump when its task tab is closed before the copy is read", async () => {
    const { pending, tab } = await parkWhileCopyLoads("task-closed-loading");

    act(() => useEpicCanvasStore.getState().closeTab(TAB_ID));
    await advanceLegendListTime(0);
    act(() => useEpicCanvasStore.getState().setActiveTab(TAB_ID));
    await advanceLegendListTime(0);
    expect(canvasChatNode(OWNER_NODE.id)?.instanceId).toBe(tab.instanceId);
    await answerAndShowCopy(pending.deferred);

    expect(landedRow()).toBeNull();
    expect(tabsWaiting()).toEqual([]);
  });

  /** A settled permission, the answer to it drawn apart from its card. */
  async function publishAnsweredRequest(): Promise<void> {
    fixtureState.cloudResolverFixture = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [
        [
          assistantMessage("m-asking", [
            {
              type: "approval",
              blockId: "asking-block",
              parentBlockId: null,
              status: "completed",
              timestamp: 10,
              toolName: "bash",
              description: null,
              inputSummary: null,
              inputDetail: null,
              decision: null,
              request: {
                requestId: "r1",
                input: null,
                secret: null,
                settlement: {
                  outcome: "allowedOnce",
                  at: Date.now(),
                  by: "owner",
                  answers: [],
                  note: null,
                },
              },
            },
          ]),
          userMessage("m-between"),
          {
            ...userMessage("request-answer:r1"),
            sender: {
              type: "agent",
              harnessId: "starfleet-cli",
              agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
              displayName: null,
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            message: {
              kind: "agent",
              content: { type: "doc" },
              fromAgentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
              senderTitle: null,
              senderHarnessId: null,
              reply: { expectsReply: false },
              inReplyTo: null,
            },
          },
        ],
      ],
    });
  }

  it("lands a request's link pressed in a copy the tab shows", async () => {
    await publishAnsweredRequest();
    createCanvasAuthority("ready");
    const node = { ...OWNER_NODE, instanceId: "linked-in-copy" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);
    await waitForCanvasHandle(node, "owner");
    act(() => {
      canvas.canvasStreamCallbacks[0].onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    const link = await screen.findByRole("button", { name: /allowed today/ });
    const parked: string[] = [];
    onTestFinished(
      useChatTranscriptJumpStore.subscribe((state) => {
        parked.push(...Object.keys(state.requestsByTab));
      }),
    );

    fireEvent.click(link);
    await advanceLegendListTime(0);

    expect(parked[0]).toBe(node.instanceId);
    await waitFor(() => expect(tabsWaiting()).toEqual([]));
    await waitFor(() =>
      expect(
        landedRow()
          ?.closest("[data-message-id]")
          ?.getAttribute("data-message-id"),
      ).toBe("request-answer:r1"),
    );
  });

  it("switches from the held pool view to the refused ready owner copy", async () => {
    const authority = createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "held-pool-owner-refusal" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    const poolCallbacks = canvas.canvasStreamCallbacks[0];
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
    });

    act(() => restoreCanvasOwner(authority));
    await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(2));
    const ownerHandle = await waitForCanvasHandle(node, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
    const ownerCallbacks = canvas.canvasStreamCallbacks[1];
    act(() => {
      ownerCallbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    expect(ownerHandle.store.getState().fatalClose).toMatchObject({
      code: "HOST_OLDER_THAN_DATA",
    });

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(canvas.canvasStreamCallbacks).toHaveLength(2);
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });
  });

  it("keeps the fallback copy parked when its owner returns ready", async () => {
    const authority = createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "parked-pool-copy" };
    __setAgentActivityPlaneAnsweringForTests();
    setEpicSurfaceVisibility(TASK_ID, TAB_ID, true);
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    const poolCallbacks = canvas.canvasStreamCallbacks[0];
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();

    setEpicSurfaceVisibility(TASK_ID, TAB_ID, false);
    __syncEpicParkingOpenTabsForTests();
    await advanceLegendListTime(PARK_HIDDEN_EPIC_AFTER_MS);
    expect(isEpicParked(TASK_ID)).toBe(true);
    const streamCountAtPark = canvas.canvasStreamCallbacks.length;

    act(() => restoreCanvasOwner(authority));
    await advanceLegendListTime(0);
    expect(screen.getByText("here is the change")).not.toBeNull();
    expect(canvas.canvasStreamCallbacks).toHaveLength(streamCountAtPark);
    expect(canvasHandle(node, "pool")).toBeNull();
  });

  it("converts a ready owner's published copy with its clicked owner, then routes to the pool after damped death", async () => {
    const authority = createCanvasAuthority("ready");
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Owner's computer",
    });
    const publishedNode = makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
      ownerHostId: OWNER_NODE.hostId,
      name: OWNER_NODE.name,
      hostId: POOL_ID,
    });
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);

    await waitFor(() => {
      expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
        type: "chat",
        id: OWNER_NODE.id,
        hostId: OWNER_NODE.hostId,
        ownerUserId: "u-1",
      });
    });
    const liveNode = canvasChatNode(OWNER_NODE.id);
    if (liveNode?.type !== "chat") {
      throw new Error("expected the published tile to convert to a live chat");
    }
    const ownerHandle = await waitForCanvasHandle(liveNode, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);

    markCanvasOwnerDead(authority);
    publishTestSelectionAuthority(authority.authority.engine);
    await waitFor(() => expect(canvas.canvasStreamCallbacks).toHaveLength(2));
    const poolHandle = await waitForCanvasHandle(liveNode, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
      type: "chat",
      hostId: OWNER_NODE.hostId,
      ownerUserId: "u-1",
    });
  });

  describe("a saved copy of a chat whose computer is away", () => {
    function signInAsTeammate(): void {
      useAuthStore.setState({
        profile: { userId: "u-2", userName: "Other", email: "u2@example.test" },
        contextMetadata: { userId: "u-2", username: "Other" },
      });
    }

    async function restoreSavedCopy(): Promise<void> {
      environments.list ??= { environments: [] };
      createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      openCanvasChat(publishedCanvasChat("host-1"));
      renderCanvas();
      await advanceLegendListTime(0);
    }

    it("becomes the chat itself, as its row opens it, for a teammate's chat", async () => {
      signInAsTeammate();
      await restoreSavedCopy();

      await waitFor(() => {
        expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
          type: "chat",
          hostId: OWNER_NODE.hostId,
          ownerUserId: "u-1",
        });
      });
      const saved = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
      expect(
        Object.values(saved?.tilesByInstanceId ?? {}).map((tile) => tile?.type),
      ).toEqual(["chat"]);
    });

    it("stays the copy for a team computer's chat", async () => {
      signInAsTeammate();
      environments.list = {
        environments: [
          {
            environmentId: "u-1",
            ownerKind: "organization",
            ownerId: "team-1",
            roomId: "room-team",
            label: "acme",
          },
        ],
      };
      await restoreSavedCopy();

      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(canvasChatNode(OWNER_NODE.id)).toBeNull();
    });

    it("stays the copy for the viewer's own chat", async () => {
      await restoreSavedCopy();

      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(canvasChatNode(OWNER_NODE.id)).toBeNull();
    });
  });

  it("says the session is read-only on a published copy's pending feedback draft, with no Send or Skip", async () => {
    createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    await publishCohort([
      publishedToolCall("feedback-draft-1", {
        feedbackDraft: PENDING_FEEDBACK_DRAFT,
      }),
    ]);
    openCanvasChat(publishedCanvasChat(POOL_ID));
    renderCanvas();
    await advanceLegendListTime(0);

    expect(
      await screen.findByText("This session is read-only."),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Skip/ })).toBeNull();
  });

  it("holds a feedback draft's controls disabled and says it is unavailable in one's own copy of a chat whose computer cannot be reached", async () => {
    createCanvasAuthority("dead");
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Owner's computer",
    });
    await clearChatPartCache(undefined);
    await publishCohort([
      publishedToolCall("feedback-draft-1", {
        feedbackDraft: PENDING_FEEDBACK_DRAFT,
      }),
    ]);
    openCanvasChat(publishedCanvasChat(POOL_ID));
    renderCanvas();
    await advanceLegendListTime(0);

    const diagnostics = await screen.findByText("Include diagnostic data");
    const card = diagnostics.closest("div.flex-col.gap-2");
    if (!(card instanceof HTMLElement)) throw new Error("expected the card");
    for (const name of [/^Send/, /^Skip/, /^View/]) {
      expect(
        within(card).getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);
    }
    expect(within(card).getByRole("checkbox").hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      within(card)
        .getByRole("button", { name: /^Send/ })
        .querySelector('[aria-hidden="true"]'),
    ).toBeNull();
    expect(
      screen.getByText(
        "This feedback draft is unavailable. Try again when its computer is connected.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("This session is read-only.")).toBeNull();
    expect(
      runtime.messenger?.calls.filter((call) =>
        call.method.startsWith("chat.feedbackDraft."),
      ),
    ).toEqual([]);
  });

  it.each(["checking", "host-starting"] as const)(
    "says the session is read-only, with no Send or Skip and no unavailable line, on a feedback draft in one's own copy whose computer reads %s",
    async (status) => {
      createCanvasAuthority("dead");
      mockUseHostReachability.mockReturnValue({
        status,
        hostLabel: "Owner's computer",
      });
      await clearChatPartCache(undefined);
      await publishCohort([
        publishedToolCall("feedback-draft-1", {
          feedbackDraft: PENDING_FEEDBACK_DRAFT,
        }),
      ]);
      openCanvasChat(publishedCanvasChat(POOL_ID));
      renderCanvas();
      await advanceLegendListTime(0);

      expect(
        await screen.findByText("This session is read-only."),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Skip/ })).toBeNull();
      expect(
        screen.queryByText(
          "This feedback draft is unavailable. Try again when its computer is connected.",
        ),
      ).toBeNull();
    },
  );

  it("keeps the read-only line and no buttons on a feedback draft in someone else's copy whose computer cannot be reached", async () => {
    createCanvasAuthority("dead");
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Owner's computer",
    });
    useAuthStore.setState({
      profile: { userId: "u-2", userName: "Other", email: "u2@example.test" },
      contextMetadata: { userId: "u-2", username: "Other" },
    });
    await clearChatPartCache(undefined);
    await publishCohort([
      publishedToolCall("feedback-draft-1", {
        feedbackDraft: PENDING_FEEDBACK_DRAFT,
      }),
    ]);
    // Their chat reads here as its copy once the cloud's own stream refuses it.
    const node = { ...OWNER_NODE, instanceId: "teammate-pool-copy" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);
    await waitForCanvasHandle(node, "pool");
    act(() => {
      canvas.canvasStreamCallbacks[0].onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });

    expect(
      await screen.findByText("This session is read-only."),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Skip/ })).toBeNull();
    expect(
      screen.queryByText(
        "This feedback draft is unavailable. Try again when its computer is connected.",
      ),
    ).toBeNull();
  });

  it("draws an MCP App's own row, not the plain tool row, in a published copy", async () => {
    createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    await publishCohort([
      publishedToolCall("mcp-app-1", {
        toolName: "open_budget",
        inputSummary: "open_budget",
        mcpApp: {
          server: "Sheets",
          tool: "open_budget",
          resourceUri: "ui://sheets/budget",
          snapshot: {
            path: "files/mcp-apps/budget.html",
            sha256: "a".repeat(64),
          },
          csp: {
            connectDomains: [],
            resourceDomains: [],
            frameDomains: [],
            baseUriDomains: [],
          },
          permissions: [],
          prefersBorder: false,
          toolInput: { year: 2026 },
          toolResult: { content: [{ type: "text", text: "ok" }] },
          source: {
            originChatId: "chat-1",
            harnessId: "claude",
            nativeSessionId: "session-1",
            serverKey: "b".repeat(64),
          },
          modelContext: null,
        },
      }),
    ]);
    openCanvasChat(publishedCanvasChat(POOL_ID));
    renderCanvas();
    await advanceLegendListTime(0);

    expect(await screen.findByTestId("mcp-app-row")).not.toBeNull();
  });

  it("holds a feedback draft's controls with no read-only line in one's own copy whose resting sandbox the composer wakes", async () => {
    createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    await publishCohort([
      publishedToolCall("feedback-draft-1", {
        feedbackDraft: PENDING_FEEDBACK_DRAFT,
      }),
    ]);
    sandboxSurface.state = {
      kind: "resting",
      sandbox: sandboxSummaryFixture({
        id: "sbx-resting",
        hostId: OWNER_NODE.hostId,
        displayName: "resting-box",
        state: "suspended",
      }),
      configuration: { kind: "personal" },
    };
    openCanvasChat(publishedCanvasChat(POOL_ID));
    renderCanvas();
    await advanceLegendListTime(0);

    const diagnostics = await screen.findByText("Include diagnostic data");
    const card = diagnostics.closest("div.flex-col.gap-2");
    if (!(card instanceof HTMLElement)) throw new Error("expected the card");
    for (const name of [/^Send/, /^Skip/]) {
      expect(
        within(card).getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);
    }
    expect(screen.queryByText("This session is read-only.")).toBeNull();
  });
});
