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
  transcriptQueryTestState,
} from "./published-chat-tile-test-support";

import {
  assistantMessage,
  DEFAULT_PUBLISH,
  publishCloudChat,
  userMessage,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  chatSubscribeV17,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/contracts";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type { JsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { cloudChatQueryKeys } from "@/lib/query-keys/cloud-chat-query-keys";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import {
  cachePublicationTargets,
  holdPublicationLookup,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { queryClient } from "@/lib/query-client";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { readChatTileSurfaceOwner } from "@/lib/chats/chat-tile-surface-owner";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { openBotTab } from "@/components/task-bots/task-panel/task-panel-open";
import { openInBotsPane } from "@/lib/bots-in-tasks/open-task-pane";
import { isEpicParked } from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { __setAgentActivityPlaneAnsweringForTests } from "@/stores/agent-activity-store";

import { publishTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";

// The task of the second-id case never lists the harness's published chat.
installPublishedChatTileHooks((testName) =>
  testName.includes("under a second id") ? { seedOwnerRecord: false } : {},
);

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

  /** The task's session at the chat's own computer, which reads its copy. */
  function serveTaskFromTheChatsComputer() {
    Object.assign(canvas.session, { hostId: OWNER_NODE.hostId });
    canvas.sessionClientHostId = OWNER_NODE.hostId;
    return holdPublicationLookup(TASK_ID, OWNER_NODE.hostId);
  }

  /** The row the task lists, which an open tab of the chat answers first. */
  async function pressTaskRow(chatId: string): Promise<void> {
    act(() =>
      openBotTab(
        TASK_ID,
        {
          id: chatId,
          title: OWNER_NODE.name,
          hostId: OWNER_NODE.hostId,
          userId: "u-1",
          pendingMove: false,
        },
        canvas.session.hostId,
        null,
      ),
    );
    await advanceLegendListTime(0);
  }

  describe("a chat that carried on under a second id, beside another owner's tab", () => {
    // The harness's published chat is the second id; the task lists the chat
    // under its first, which Traycer cloud holds nothing for.
    const firstId = "chat-before-it-carried-on";
    const secondId = OWNER_NODE.id;

    /** Their tab at the first id, on a task that lists the chat under it. */
    async function openTheirTabAtTheFirstId(): Promise<void> {
      createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      canvas.session.store.setState({
        chats: {
          allIds: [firstId],
          byId: {
            [firstId]: chatProjection(firstId, {
              userId: "u-1",
              hostId: OWNER_NODE.hostId,
            }),
          },
        },
      });
      // The open asks the task's registered session whose chat it opens.
      __getOpenEpicRegistryForTests().acquire(TASK_ID, () => canvas.session);
      onTestFinished(() => {
        __getOpenEpicRegistryForTests().disposeAll();
      });
      const messenger = runtime.messenger;
      if (messenger === null) throw new Error("expected the test host");
      const request = messenger.request.bind(messenger);
      const spy = vi
        .spyOn(messenger, "request")
        .mockImplementation((method, params, options) => {
          if (method === "epic.listChatPublicationTargets") {
            return Promise.resolve({
              redirected: [{ chatId: firstId, publicationChatId: secondId }],
            });
          }
          if (
            method === "epic.resolveCloudChatHead" &&
            "chatId" in params &&
            params.chatId === firstId
          ) {
            return Promise.resolve({
              chat: null,
              outcome: { status: "unpublished" },
            });
          }
          return request(method, params, options);
        });
      onTestFinished(() => spy.mockRestore());
      // The session is at the chat's own computer: it answers the lookup and
      // serves the copy.
      Object.assign(canvas.session, { hostId: OWNER_NODE.hostId });
      canvas.sessionClientHostId = OWNER_NODE.hostId;
      openCanvasChat({
        ...OWNER_NODE,
        id: firstId,
        instanceId: "their-tab-at-the-first-id",
        ownerUserId: "u-2",
      });
    }

    async function expectTheOwnersTranscriptBesideTheirTab(): Promise<void> {
      await waitFor(() => {
        const tiles = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
        expect(
          Object.values(tiles?.tilesByInstanceId ?? {}).map(
            (tile) => tile?.type,
          ),
        ).toEqual(["chat", "published-chat"]);
      });
      await advanceLegendListTime(0);
      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: secondId,
        ownerUserId: "u-1",
      });
    }

    it("shows the copy for the chat's second id's live tab", async () => {
      await openTheirTabAtTheFirstId();
      openCanvasChat({
        ...OWNER_NODE,
        instanceId: "live-tab-under-the-second-id",
      });
      renderCanvas();
      await advanceLegendListTime(0);

      await expectTheOwnersTranscriptBesideTheirTab();
    });

    it("shows the transcript for an open under the first id, where the second is known", async () => {
      await openTheirTabAtTheFirstId();
      cachePublicationTargets({
        hostId: OWNER_NODE.hostId,
        epicId: TASK_ID,
        chatIds: [firstId],
        viewerUserId: "u-1",
        redirected: [{ chatId: firstId, publicationChatId: secondId }],
      });
      onTestFinished(() => queryClient.clear());
      renderCanvas();
      await advanceLegendListTime(0);

      act(() => {
        openTileWithNavigation(
          chatTileIntent(
            {
              node: {
                ...OWNER_NODE,
                id: firstId,
                instanceId: "asked-under-the-first-id",
              },
              chatOwnerUserId: "u-1",
            },
            { tabId: TAB_ID },
            "explicit",
            "direct_ui",
          ),
          commitWithoutNavigation,
          { ...MANUAL_TILE_OPEN, provenance: "user" },
        );
      });

      await expectTheOwnersTranscriptBesideTheirTab();
    });

    it("gives the copy's tab to the chat once their tab is gone and the task's row of it is pressed", async () => {
      await openTheirTabAtTheFirstId();
      cachePublicationTargets({
        hostId: OWNER_NODE.hostId,
        epicId: TASK_ID,
        chatIds: [firstId],
        viewerUserId: "u-1",
        redirected: [{ chatId: firstId, publicationChatId: secondId }],
      });
      onTestFinished(() => queryClient.clear());
      serveTaskFromTheChatsComputer();
      renderCanvas();
      await advanceLegendListTime(0);
      await pressTaskRow(firstId);
      await expectTheOwnersTranscriptBesideTheirTab();
      const panes = () =>
        collectPanes(
          useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root ?? null,
        );
      // The task's bots have a pane of their own, on the left.
      const [copys, theirs] = panes();
      act(() =>
        useEpicCanvasStore
          .getState()
          .closeCanvasTab(TAB_ID, theirs.id, "their-tab-at-the-first-id"),
      );
      await advanceLegendListTime(0);

      await pressTaskRow(firstId);

      expect(panes().map((pane) => pane.id)).toEqual([copys.id]);
      expect(
        Object.values(
          useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
            ?.tilesByInstanceId ?? {},
        ),
      ).toEqual([
        expect.objectContaining({
          type: "chat",
          id: firstId,
          hostId: OWNER_NODE.hostId,
        }),
      ]);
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
      const copy = publishedCanvasChat("host-1");
      openCanvasChat(copy);
      renderCanvas();
      await advanceLegendListTime(0);
      // WebCrypto runs outside the fake list clock, which can advance
      // past waitFor's deadline before transcript verification finishes.
      const read = fixtureState.queryClient.getQueryCache().find({
        queryKey: cloudChatQueryKeys.scope(
          copy.hostId,
          readCloudChatViewerId(),
        ),
        exact: false,
      });
      if (!read?.promise) throw new Error("Expected the saved chat read");
      await read.promise;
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

  describe("a tab that names nobody, on a chat the task then lists", () => {
    const tab: EpicCanvasTileRef = {
      id: OWNER_NODE.id,
      instanceId: "unnamed-tab",
      type: "chat",
      name: OWNER_NODE.name,
      hostId: OWNER_NODE.hostId,
    };

    function savedTab(): EpicCanvasTileRef | undefined {
      return useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
        ?.tilesByInstanceId[tab.instanceId];
    }

    /** The canvas marks a tab's chat as it likes; only the name is at stake. */
    function expectUnnamed(): void {
      expect(savedTab()).toMatchObject(tab);
      expect(savedTab()).not.toHaveProperty("ownerUserId");
    }

    function panes() {
      const root = useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
      if (root === null || root === undefined) {
        throw new Error("expected a canvas");
      }
      return collectPanes(root);
    }

    function shownOwner(named: string | undefined): string | null {
      return readChatTileSurfaceOwner({
        epicId: TASK_ID,
        chatId: tab.id,
        hostId: tab.hostId,
        instanceId: tab.instanceId,
        ownerUserId: named,
      });
    }

    /** The frames of a live window of `ownerUserId`'s chat, on `stream`. */
    function stream(ownerUserId: string): void {
      const snapshot = poolWindowSnapshot(
        ownerUserId,
        "Streamed into the tab",
        OWNER_NODE.hostId,
      );
      act(() => {
        const callbacks = canvas.canvasStreamCallbacks[0];
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(snapshot);
        callbacks.onSkeletonChunk(poolWindowSkeleton(snapshot));
      });
    }

    /** Opens `opened` and streams `ownerUserId`'s chat into it. */
    async function showLive(opened: EpicCanvasTileRef, ownerUserId: string) {
      // What the tab shows is told by the real view, once it commits.
      transcriptQueryTestState.useRealChatSessionView = true;
      const authority = createCanvasAuthority("ready");
      // The task lists the chat with no copy in Traycer cloud yet, which is
      // nothing to name the tab by.
      seedOwnerRecord(ownerUserId, OWNER_NODE.hostId);
      canvas.session.store.setState({ chatRecordHeads: {} });
      // An open asks the task's registered session whose a chat is.
      act(() => {
        __getOpenEpicRegistryForTests().acquire(TASK_ID, () => canvas.session);
      });
      onTestFinished(() => __getOpenEpicRegistryForTests().disposeAll());
      openCanvasChat(opened);
      renderCanvasWithCloudChatRow(true);
      await advanceLegendListTime(0);
      await waitForCanvasHandle(opened, "owner");
      stream(ownerUserId);
      const named = opened.type === "chat" ? opened.ownerUserId : undefined;
      await waitFor(() => expect(shownOwner(named)).toBe(ownerUserId));
      expect(savedTab()).toMatchObject(opened);
      return authority;
    }

    it.each([
      { computer: "stays connected", drops: false },
      { computer: "has dropped out", drops: true },
    ])(
      "leaves another owner's tab unnamed, and opens the listed chat's copy from its row, while its computer $computer",
      async ({ drops }) => {
        const authority = await showLive(tab, "u-2");
        if (drops) {
          act(() => markCanvasOwnerDead(authority));
          await waitFor(() => expect(shownOwner(undefined)).toBeNull());
        }
        const paneId = panes().find((pane) =>
          pane.tabInstanceIds.includes(tab.instanceId),
        )?.id;

        act(() => seedOwnerRecord("u-1", OWNER_NODE.hostId));
        await advanceLegendListTime(0);
        expectUnnamed();

        fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));
        await advanceLegendListTime(0);

        expectUnnamed();
        expect(
          panes().find((pane) => pane.tabInstanceIds.includes(tab.instanceId))
            ?.id,
        ).toBe(paneId);
        const tiles =
          useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
            ?.tilesByInstanceId ?? {};
        const front = panes().flatMap((pane) =>
          pane.activeTabId === null ? [] : [tiles[pane.activeTabId]],
        );
        expect(front).toContainEqual(
          expect.objectContaining({
            type: "published-chat",
            ownerUserId: "u-1",
          }),
        );
        expect(Object.keys(tiles)).toHaveLength(2);
      },
    );

    /** The instance in front of each pane, and what each tab is. */
    function canvasNow() {
      const tiles = Object.values(
        useEpicCanvasStore.getState().canvasByTabId[TAB_ID]
          ?.tilesByInstanceId ?? {},
      ).filter((tile) => tile !== undefined);
      return {
        front: panes().map((pane) => pane.activeTabId),
        kinds: tiles.map((tile) => tile.type),
      };
    }

    async function pressRow(): Promise<void> {
      fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));
      await advanceLegendListTime(0);
    }

    it.each([
      { connection: "is reconnecting", status: "reconnecting", shown: null },
      { connection: "is open", status: "open", shown: "u-2" },
    ] as const)(
      "opens the copy beside a tab named for the listed owner that shows another's chat, while its stream $connection",
      async ({ status, shown }) => {
        const named = { ...tab, ownerUserId: "u-1" };
        await showLive(named, "u-2");
        act(() => {
          canvas.canvasStreamCallbacks[0].onConnectionStatus(
            status,
            null,
            null,
            null,
          );
        });
        expect(shownOwner("u-1")).toBe(shown);
        const before = savedTab();
        act(() => seedOwnerRecord("u-1", OWNER_NODE.hostId));
        await advanceLegendListTime(0);

        await pressRow();

        expect(canvasNow()).toEqual({
          front: [expect.not.stringMatching(tab.instanceId)],
          kinds: ["chat", "published-chat"],
        });
        expect(savedTab()).toEqual(before);

        // What is on screen is replaced, by the listed owner's own chat.
        stream("u-1");
        await waitFor(() => expect(shownOwner("u-1")).toBe("u-1"));

        await pressRow();

        expect(canvasNow()).toEqual({
          front: [tab.instanceId],
          kinds: ["chat"],
        });
      },
    );

    it("names the tab that shows the listed owner's own chat", async () => {
      await showLive(tab, "u-1");

      act(() => seedOwnerRecord("u-1", OWNER_NODE.hostId));

      await waitFor(() =>
        expect(savedTab()).toMatchObject({ ...tab, ownerUserId: "u-1" }),
      );
    });
  });

  describe("the listed owner's copy, opened beside another owner's tab", () => {
    const theirs: EpicCanvasTileRef = {
      id: OWNER_NODE.id,
      instanceId: "their-tab",
      type: "chat",
      name: OWNER_NODE.name,
      hostId: OWNER_NODE.hostId,
      ownerUserId: "u-2",
    };

    function tabs() {
      const canvasState = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
      const root = canvasState?.root;
      if (root === null || root === undefined) {
        throw new Error("expected a canvas");
      }
      return collectPanes(root).map((pane) =>
        pane.tabInstanceIds.map((instanceId) => ({
          front: pane.activeTabId === instanceId,
          tile: canvasState?.tilesByInstanceId[instanceId],
        })),
      );
    }

    async function pressRow(): Promise<void> {
      fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));
      await advanceLegendListTime(0);
    }

    /** The open the Bots list makes of a tab it already holds: the copy's own. */
    async function openCopyItself(): Promise<void> {
      const copy = tabs()
        .flat()
        .find((entry) => entry.tile?.type === "published-chat")?.tile;
      if (copy?.type !== "published-chat")
        throw new Error("expected the open copy");
      act(() => openInBotsPane(TASK_ID, { node: copy }));
      await advanceLegendListTime(0);
    }

    it.each([
      { again: "its row is pressed", open: pressRow, servedByOwner: false },
      {
        again: "the copy itself is opened",
        open: openCopyItself,
        servedByOwner: false,
      },
      {
        again: "the task's row of it is pressed",
        open: () => pressTaskRow(OWNER_NODE.id),
        servedByOwner: false,
      },
      {
        again: "the task's row of it is pressed, on the chat's own computer,",
        open: () => pressTaskRow(OWNER_NODE.id),
        servedByOwner: true,
      },
    ])(
      "waits beside the other tab, and takes the chat's live tab in its place once $again with that tab gone",
      async ({ open, servedByOwner }) => {
        createCanvasAuthority("ready");
        act(() => {
          __getOpenEpicRegistryForTests().acquire(
            TASK_ID,
            () => canvas.session,
          );
        });
        if (servedByOwner) serveTaskFromTheChatsComputer().answer([]);
        onTestFinished(() => __getOpenEpicRegistryForTests().disposeAll());
        openCanvasChat(theirs);
        renderCanvasWithCloudChatRow(true);
        await advanceLegendListTime(0);

        await pressRow();
        const beside = tabs();
        expect(beside).toMatchObject([
          [
            { front: false, tile: { instanceId: theirs.instanceId } },
            { front: true, tile: { type: "published-chat" } },
          ],
        ]);

        // Opened again while the other tab is there, the copy stays.
        await open();
        expect(tabs()).toEqual(beside);

        const root = useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
        if (root === null || root === undefined) {
          throw new Error("expected a canvas");
        }
        const paneId = collectPanes(root)[0].id;
        act(() => {
          useEpicCanvasStore
            .getState()
            .closeCanvasTab(TAB_ID, paneId, theirs.instanceId);
        });
        await advanceLegendListTime(0);
        expect(tabs()).toEqual([[beside[0][1]]]);

        await open();

        await waitFor(() =>
          expect(tabs()).toMatchObject([
            [
              {
                front: true,
                tile: {
                  type: "chat",
                  id: OWNER_NODE.id,
                  hostId: OWNER_NODE.hostId,
                },
              },
            ],
          ]),
        );
        expect(tabs().flat()).toHaveLength(1);
      },
    );
  });
});
