import {
  cloudPartRequests,
  cloudResolverRequests,
  installPublishedChatTileHooks,
  runtime,
  mockUseHostReachability,
  mountPublishedChatCanvas,
  fixtureState,
  transcriptQueryTestState,
} from "./published-chat-tile-test-support";

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  assistantMessage,
  DEFAULT_PUBLISH,
  publishCloudChat,
  servingBehaviour,
  userMessage,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import {
  chatSubscribeV17,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/contracts";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import * as durablePoolTransport from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import * as poolReadiness from "@traycer-clients/shared/host-transport/remote";
import * as sessionConnectivity from "@/lib/host/session-connectivity";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

installPublishedChatTileHooks();

/** Count listeners still attached after a render replaces the prior body. */
function trackClientSubscriptions(client: HostClient<HostRpcRegistry>) {
  const subscribe = client.onChange.bind(client);
  const active = new Set<() => void>();
  const registrations = vi
    .spyOn(client, "onChange")
    .mockImplementation((listener) => {
      const unsubscribe = subscribe(listener);
      active.add(unsubscribe);
      return () => {
        active.delete(unsubscribe);
        unsubscribe();
      };
    });
  return { activeCount: () => active.size, registrations };
}

describe("TabGroupView with the live and published chat renderers", () => {
  const canvas = mountPublishedChatCanvas();
  const {
    canvasChatNode,
    createCanvasAuthority,
    currentPoolDirectoryEntry,
    deliverWindow,
    expectOnePoolFailureNotification,
    FATAL_INDEX_UNAVAILABLE,
    FATAL_OWNER_STORE_REFUSAL,
    installRealPoolChatTransport,
    installRealPoolTransportForFirstStream,
    installRecordingChatTransport,
    markCanvasOwnerDead,
    markCanvasChatSetAside,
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
    setChatProjectionsForTest,
    startDeferredPoolCopyRead,
    TAB_ID,
    TASK_ID,
    waitForCanvasHandle,
  } = canvas;

  function setThreadAuthority(
    hostId: string | null,
    userId: string | null,
  ): void {
    const parentId = "published-thread-parent";
    const parent: ChatProjection = {
      id: parentId,
      title: "Published thread parent",
      parentId: null,
      chatKind: "bot",
      createdAt: 1,
      updatedAt: 2,
      userId,
      ownedByViewer: false,
      hostId,
      isTitleEditedByUser: false,
      docResident: null,
      settings: null,
      archivedAt: null,
      pendingMove: false,
    };
    const thread: ChatProjection = {
      id: OWNER_NODE.id,
      title: "Internal thread title",
      parentId,
      threadOf: parentId,
      chatKind: "thread",
      external: {
        provider: "slack",
        conversationId: "C-published",
        title: "Published discussion",
        url: "https://slack.com/archives/C-published/p123",
      },
      createdAt: 1,
      updatedAt: 2,
      userId,
      ownedByViewer: false,
      hostId,
      isTitleEditedByUser: false,
      docResident: null,
      settings: null,
      archivedAt: null,
      pendingMove: false,
    };
    act(() => setChatProjectionsForTest([thread, parent]));
  }

  it("keeps a published copy from borrowing same-id thread facts from another host or owner", async () => {
    const publishedNode = {
      ...publishedCanvasChat(POOL_ID),
      instanceId: "published-thread-authority",
    };
    transcriptQueryTestState.useRealChatSessionView = true;
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);
    await screen.findByTestId("chat-tile");
    setThreadAuthority("live-host-a", "u-1");
    expect(screen.queryByTestId("courier-thread-header")).toBeNull();

    act(() => setThreadAuthority(OWNER_NODE.hostId, "another-owner"));
    expect(screen.queryByTestId("courier-thread-header")).toBeNull();

    act(() => setThreadAuthority(OWNER_NODE.hostId, "u-1"));
    const header = await screen.findByTestId("courier-thread-header");
    expect(header.textContent).toContain("Published discussion");
    expect(
      within(header).getByRole("button", { name: "Open in Slack" }),
    ).not.toBeNull();
  });

  it("withholds a published header when the legacy owner host is empty and the projected row has no host", async () => {
    const publishedNode = {
      ...publishedCanvasChat(POOL_ID),
      instanceId: "published-thread-without-owner-host",
      ownerHostId: "",
    };
    transcriptQueryTestState.useRealChatSessionView = true;
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);
    await screen.findByTestId("chat-tile");
    setThreadAuthority(null, "u-1");

    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
  });

  function recordPublishedReadResponders(): string[] {
    const readsByHost: string[] = [];
    const createRequester: unknown = Reflect.get(
      HostClient.prototype,
      "createRequesterForHostId",
    );
    if (typeof createRequester !== "function") {
      throw new Error("expected HostClient.createRequesterForHostId");
    }
    const requesterSpy = vi
      .spyOn(HostClient.prototype, "createRequesterForHostId")
      .mockImplementation(function (this: HostClient<HostRpcRegistry>, hostId) {
        const requester: unknown = Reflect.apply(createRequester, this, [
          hostId,
        ]);
        if (!(requester instanceof HostClient))
          throw new Error("expected a requester");
        return new Proxy(requester, {
          get(target, property, receiver) {
            const member: unknown = Reflect.get(target, property, receiver);
            if (typeof member !== "function") return member;
            return (...args: unknown[]): unknown => {
              if (args[0] === "epic.resolveCloudChatHead" && hostId !== null)
                readsByHost.push(hostId);
              if (
                args[0] === "epic.resolveCloudChatHead" &&
                hostId === OWNER_NODE.hostId
              ) {
                return Promise.reject(new Error("the computer is unreachable"));
              }
              return Reflect.apply(member, target, args);
            };
          },
        });
      });
    onTestFinished(() => requesterSpy.mockRestore());
    const messenger = runtime.messenger;
    if (messenger === null) throw new Error("expected the test messenger");
    const request = messenger.request.bind(messenger);
    const listSpy = vi
      .spyOn(messenger, "request")
      .mockImplementation((method, params, options) => {
        const published = fixtureState.cloudResolverFixture;
        if (method === "epic.listCloudChats" && published !== null)
          return Promise.resolve({ chats: [published.summary] });
        return request(method, params, options);
      });
    onTestFinished(() => listSpy.mockRestore());
    return readsByHost;
  }

  it("reads the clicked owner on a cold off-switch, rejects the other row, and opens windows after reopening", async () => {
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    expect(fixtureState.accountBinding?.directory.hasConcludedDiscovery()).toBe(
      true,
    );
    expect(
      fixtureState.accountBinding?.directory.findById(OWNER_NODE.hostId),
    ).not.toBeNull();
    expect(
      fixtureState.accountBinding?.directory.findById(POOL_ID),
    ).not.toBeNull();
    const firstNode = { ...OWNER_NODE, instanceId: "cold-pool-instance" };
    const paneId = openCanvasChat(firstNode);
    renderCanvas();
    await advanceLegendListTime(0);
    expect(canvas.canvasStreamCallbacks).toHaveLength(1);
    const coldPool = await waitForCanvasHandle(firstNode, "pool");
    expect(coldPool.servingHostId).toBe(POOL_ID);
    expect(canvas.canvasStreamCallbacks).toHaveLength(1);
    const coldCallbacks = canvas.canvasStreamCallbacks[0];
    fixtureState.cloudResolverOwnerUserId = "different-owner";
    const poolHandshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
    if (poolHandshake === null || poolHandshake === undefined) {
      throw new Error("expected the ready pool handshake for the cold refusal");
    }
    const onPoolStreamHandshake = coldCallbacks.onPoolStreamHandshake;
    if (onPoolStreamHandshake === undefined) {
      throw new Error("expected the pool handshake callback");
    }
    act(() => {
      onPoolStreamHandshake(poolHandshake);
      coldCallbacks.onConnectionStatus("open", null, null, null);
      coldCallbacks.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(coldPool.store.getState().fatalClose).toMatchObject({
      code: "CHAT_INDEX_UNAVAILABLE",
    });
    seedOwnerRecord("projected-owner-after-open", OWNER_NODE.hostId);
    await advanceLegendListTime(0);

    await waitFor(() =>
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      }),
    );

    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "This bot could not be identified",
      ),
    );
    expect(screen.queryByText("here is the change")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );

    fixtureState.cloudResolverOwnerUserId = null;
    await act(async () => {
      await fixtureState.queryClient.invalidateQueries();
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(screen.queryByText("This bot could not be identified")).toBeNull();

    const reopenedNode = {
      ...OWNER_NODE,
      instanceId: "reopened-pool-instance",
    };
    const streamsBeforeReopen = canvas.canvasStreamCallbacks.length;
    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(TAB_ID, paneId, firstNode.instanceId);
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, reopenedNode);
    });
    await advanceLegendListTime(0);
    const reopenedPool = await waitForCanvasHandle(reopenedNode, "pool");
    expect(reopenedPool.servingHostId).toBe(POOL_ID);
    expect(canvas.canvasStreamCallbacks).toHaveLength(streamsBeforeReopen + 1);
    const reopenedCallbacks = canvas.canvasStreamCallbacks[streamsBeforeReopen];
    deliverWindow(reopenedCallbacks, "New pool window after reopening");
    expect(
      await screen.findByText("New pool window after reopening"),
    ).not.toBeNull();
    expect(reopenedPool.store.getState()).toMatchObject({
      connectionStatus: "open",
      snapshotLoaded: true,
      access: { ownerUserId: "u-1" },
    });
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it("routes CHAT_INDEX_UNAVAILABLE through the owner-qualified pool handle and reads the published transcript", async () => {
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const node = { ...OWNER_NODE, instanceId: "owner-qualified-index-refusal" };
    openCanvasChat(node);
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));

    const clickedNode = await waitFor(() => {
      const candidate = canvasChatNode(OWNER_NODE.id);
      expect(candidate).not.toBeNull();
      return candidate;
    });
    if (clickedNode === null) throw new Error("expected the clicked chat tile");
    const poolHandle = await waitForCanvasHandle(clickedNode, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    const callbacks = canvas.canvasStreamCallbacks.at(0);
    if (callbacks === undefined) {
      throw new Error("expected the owner-qualified pool stream callback");
    }
    const poolHandshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
    if (poolHandshake === null || poolHandshake === undefined) {
      throw new Error("expected the ready pool handshake");
    }
    const onPoolStreamHandshake = callbacks.onPoolStreamHandshake;
    if (onPoolStreamHandshake === undefined) {
      throw new Error("expected the pool handshake callback");
    }
    act(() => {
      onPoolStreamHandshake(poolHandshake);
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });

    await waitFor(() => {
      expect(poolHandle.store.getState().fatalClose?.code).toBe(
        "CHAT_INDEX_UNAVAILABLE",
      );
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      });
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(cloudPartRequests.length).toBeGreaterThan(0);
  });

  it("restores a saved live tile through the pool published copy when the ready pool lacks chat.subscribe", async () => {
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    await clearChatPartCache(undefined);
    const savedLiveNode = {
      ...OWNER_NODE,
      instanceId: "restored-live-pool-chat",
    };
    openCanvasChat(savedLiveNode);
    renderCanvas();
    await advanceLegendListTime(0);

    expect(canvasChatNode(savedLiveNode.id)).toMatchObject({
      type: "chat",
      id: OWNER_NODE.id,
      instanceId: savedLiveNode.instanceId,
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
    expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it("reads the copy of a chat whose computer is unreachable from Traycer cloud while the cloud serves", async () => {
    createCanvasAuthority("dead");
    handleHostIds.set(canvas.session, OWNER_NODE.hostId);
    canvas.sessionClientHostId = OWNER_NODE.hostId;
    // The task's projection holds no record of the chat, so only the cloud row names it.
    canvas.session.store.setState({ chats: { allIds: [], byId: {} } });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Ada's Mac",
    });
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const readsByHost: string[] = [];
    const createRequester: unknown = Reflect.get(
      HostClient.prototype,
      "createRequesterForHostId",
    );
    if (typeof createRequester !== "function") {
      throw new Error("expected HostClient.createRequesterForHostId");
    }
    const spy = vi
      .spyOn(HostClient.prototype, "createRequesterForHostId")
      .mockImplementation(function (this: HostClient<HostRpcRegistry>, hostId) {
        const requester: unknown = Reflect.apply(createRequester, this, [
          hostId,
        ]);
        if (!(requester instanceof HostClient)) {
          throw new Error("expected a requester");
        }
        return new Proxy(requester, {
          get(target, property, receiver) {
            const member: unknown = Reflect.get(target, property, receiver);
            if (typeof member !== "function") return member;
            return (...args: unknown[]): unknown => {
              if (args[0] === "epic.resolveCloudChatHead" && hostId !== null) {
                readsByHost.push(hostId);
              }
              if (
                args[0] === "epic.resolveCloudChatHead" &&
                hostId === OWNER_NODE.hostId
              ) {
                return Promise.reject(new Error("the computer is unreachable"));
              }
              return Reflect.apply(member, target, args);
            };
          },
        });
      });
    onTestFinished(() => spy.mockRestore());
    const messenger = runtime.messenger;
    if (messenger === null) throw new Error("expected the test messenger");
    const request = messenger.request.bind(messenger);
    const listSpy = vi
      .spyOn(messenger, "request")
      .mockImplementation((method, params, options) => {
        const published = fixtureState.cloudResolverFixture;
        if (method === "epic.listCloudChats" && published !== null) {
          return Promise.resolve({
            chats: [published.summary],
          });
        }
        return request(method, params, options);
      });
    onTestFinished(() => listSpy.mockRestore());
    openCanvasChat({
      id: OWNER_NODE.id,
      type: "chat",
      name: OWNER_NODE.name,
      hostId: OWNER_NODE.hostId,
      instanceId: "unreachable-computer-copy",
    });
    renderCanvas();
    await advanceLegendListTime(0);

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(screen.queryByText(/Could not reach the cloud/)).toBeNull();
    expect(readsByHost).toContain(POOL_ID);
    expect(readsByHost).not.toContain(OWNER_NODE.hostId);
  });

  it("continues reading a published chat through the reachable pool after B takes service", async () => {
    const authority = createCanvasAuthority("dead");
    handleHostIds.set(canvas.session, OWNER_NODE.hostId);
    canvas.sessionClientHostId = OWNER_NODE.hostId;
    canvas.session.store.setState({ chats: { allIds: [], byId: {} } });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Ada's Mac",
    });
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const readsByHost = recordPublishedReadResponders();
    openCanvasChat({
      id: OWNER_NODE.id,
      type: "chat",
      name: OWNER_NODE.name,
      hostId: OWNER_NODE.hostId,
      instanceId: "pool-to-b-copy",
    });
    renderCanvas();
    await advanceLegendListTime(0);
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(readsByHost).toContain(POOL_ID);

    await act(async () => authority.serveFromB());
    expect(authority.authority.engine.snapshot()).toMatchObject({
      effectiveHostId: "host-1",
      servingPeer: { kind: "computer", hostId: "host-1" },
    });
    const messenger = runtime.messenger;
    if (messenger === null) throw new Error("expected the test messenger");
    const callBoundary = messenger.calls.length;
    fixtureState.cloudResolverFixture = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [
        [
          userMessage("m-new-user"),
          assistantMessage("m-new", [
            {
              type: "text",
              blockId: "fresh-text",
              status: "completed",
              timestamp: 3,
              text: "Fresh after B",
            },
          ]),
        ],
      ],
    });
    await clearChatPartCache(undefined);
    void fixtureState.queryClient.invalidateQueries({
      predicate: (query) => query.queryKey.includes("cloud-chat"),
    });
    await waitFor(() =>
      expect(
        messenger.calls
          .slice(callBoundary)
          .some((call) => call.method === "epic.resolveCloudChatHead"),
      ).toBe(true),
    );
    expect(await screen.findByText("Fresh after B")).not.toBeNull();
    expect(
      messenger.calls
        .slice(callBoundary)
        .filter((call) => call.method === "epic.resolveCloudChatHead")
        .map((call) => call.authority.endpoint.hostId),
    ).toContain(POOL_ID);
  });

  it("reads a published chat through the reachable pool when B was serving as A became unreachable", async () => {
    const authority = createCanvasAuthority("ready");
    await act(async () => authority.serveFromB());
    markCanvasOwnerDead(authority);
    expect(authority.authority.engine.snapshot()).toMatchObject({
      effectiveHostId: "host-1",
      servingPeer: { kind: "computer", hostId: "host-1" },
    });
    handleHostIds.set(canvas.session, OWNER_NODE.hostId);
    canvas.sessionClientHostId = OWNER_NODE.hostId;
    canvas.session.store.setState({ chats: { allIds: [], byId: {} } });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Ada's Mac",
    });
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const readsByHost = recordPublishedReadResponders();
    openCanvasChat({
      id: OWNER_NODE.id,
      type: "chat",
      name: OWNER_NODE.name,
      hostId: OWNER_NODE.hostId,
      instanceId: "b-before-a-drop-copy",
    });
    renderCanvas();
    await advanceLegendListTime(0);

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(readsByHost).toContain(POOL_ID);
    expect(readsByHost).not.toContain(OWNER_NODE.hostId);
    expect(readsByHost).not.toContain("host-1");
  });

  it("reports the pool incompatibility when the complete-identity copy read is unusable", async () => {
    retirePoolSessionFixtures();
    const entry = poolHostDirectoryEntry(
      "wss://pool-unusable-copy.test/v1/session",
    );
    if (entry === null) throw new Error("pool test entry must build");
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
    fixtureState.cloudReadUnsupportedMethod = "epic.resolveCloudChatHead";
    await clearChatPartCache(undefined);
    const node = { ...OWNER_NODE, instanceId: "unusable-pool-copy-read" };
    openCanvasChat(node);
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));

    const clickedNode = await waitFor(() => {
      const candidate = canvasChatNode(OWNER_NODE.id);
      expect(candidate).not.toBeNull();
      return candidate;
    });
    if (clickedNode === null) throw new Error("expected the clicked chat tile");
    expect(clickedNode).toMatchObject({
      id: OWNER_NODE.id,
      instanceId: node.instanceId,
      hostId: OWNER_NODE.hostId,
      ownerUserId: "u-1",
    });
    const poolHandle = await waitForCanvasHandle(clickedNode, "pool");
    await waitFor(() => expect(pool.peer.opens).toHaveLength(1));
    expect(pool.peer.subscribeFrames).toHaveLength(0);
    let notificationIdsAtFatalClose: readonly string[] | null = null;
    const stopFatalCloseObservation = poolHandle.store.subscribe(() => {
      if (
        notificationIdsAtFatalClose === null &&
        poolHandle.store.getState().fatalClose?.code === "INCOMPATIBLE"
      ) {
        notificationIdsAtFatalClose = [
          ...useAppLocalNotificationsStore.getState().orderedIds,
        ];
      }
    });
    onTestFinished(stopFatalCloseObservation);
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(poolHandle.store.getState().fatalClose?.code).toBe("INCOMPATIBLE");
      expect(poolHandle.store.getState().poolCopyRefusal).not.toBeNull();
    });
    expect(notificationIdsAtFatalClose).toHaveLength(
      notificationIdsBefore.length + 1,
    );
    const fatalClose = poolHandle.store.getState().fatalClose;
    expect(fatalClose?.reason).toBe(
      "Stream method 'chat.subscribe' is not compatible with the host",
    );
    expect(await screen.findByText("Could not reach the cloud")).not.toBeNull();
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });

    expectOnePoolFailureNotification(notificationIdsBefore, fatalClose?.reason);
    const notifications = useAppLocalNotificationsStore.getState();
    const notificationId = notifications.orderedIds
      .filter((id) => !notificationIdsBefore.includes(id))
      .at(0);
    if (notificationId === undefined) {
      throw new Error("expected the baseline pool-close notification");
    }
    expect(notifications.byId[notificationId]).toMatchObject({
      kind: "stream.transport.error",
      sourceRef: OWNER_NODE.id,
      message: "Agent stream closed unexpectedly.",
      detail: fatalClose?.reason,
    });
  });

  it("retries a stalled copy without abandoning a sibling waiting for the same head", async () => {
    const pending = await startDeferredPoolCopyRead("shared-copy");
    const sibling = within(renderCanvas().container);
    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
    const buttons = screen.getAllByRole("button", { name: "Try again" });
    expect(buttons).toHaveLength(2);
    expect(cloudResolverRequests).toHaveLength(1);
    fixtureState.cloudResolverDeferred = null;
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(cloudResolverRequests).toHaveLength(2));
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(sibling.getByRole("button", { name: "Try again" })).not.toBeNull();
    const fixture = fixtureState.cloudResolverFixture;
    if (fixture === null)
      throw new Error("expected the published chat fixture");
    act(() => pending.deferred.resolve(servingBehaviour(fixture).resolve()));
    expect(await sibling.findByText("here is the change")).not.toBeNull();
    expect(cloudResolverRequests).toHaveLength(2);
  });

  it("retries a stalled copy on the serving pool and renders the fresh reply in place", async () => {
    const pending = await startDeferredPoolCopyRead(
      "retry-stalled-published-copy",
    );
    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    onTestFinished(() => redial.mockRestore());
    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
    const reads = cloudResolverRequests.length;
    fixtureState.cloudResolverDeferred = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(redial).toHaveBeenCalledExactlyOnceWith(POOL_ID);
    await waitFor(() => expect(cloudResolverRequests).toHaveLength(reads + 1));
    await waitFor(() => expect(cloudPartRequests.length).toBeGreaterThan(0));
    await advanceLegendListTime(0);
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(pending.pool.peer.opens).toHaveLength(1);
  });

  it("reports the refused pool close before applying status, then keeps the readable copy without a duplicate row", async () => {
    const pending = await startDeferredPoolCopyRead("deferred-readable-copy");
    const fatalReason = pending.poolHandle.store.getState().fatalClose?.reason;
    if (fatalReason === undefined) {
      throw new Error("expected the pool incompatibility reason");
    }
    const notificationIdsAtFatalClose = pending.notificationIdsAtFatalClose;
    if (notificationIdsAtFatalClose === null) {
      throw new Error("expected the close notification before stream status");
    }
    expect(notificationIdsAtFatalClose).toHaveLength(
      pending.notificationIdsBefore.length + 1,
    );
    expectOnePoolFailureNotification(
      pending.notificationIdsBefore,
      fatalReason,
    );
    const notificationIdsAfterClose = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];

    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
    const cloudPartRequestsAtTimeout = [...cloudPartRequests];

    const fixture = fixtureState.cloudResolverFixture;
    if (fixture === null)
      throw new Error("expected the published chat fixture");
    // The fake list clock can advance before Web Crypto finishes the read.
    act(() => pending.deferred.resolve(servingBehaviour(fixture).resolve()));
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(cloudPartRequests.length).toBeGreaterThan(0);
    expect(cloudPartRequestsAtTimeout).toEqual([]);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsAfterClose,
    );
  });

  it("does not read credentials or add pool listeners while the directory has no pool row", async () => {
    const binding = fixtureState.accountBinding;
    if (binding === null) throw new Error("expected the host runtime binding");
    const entry = currentPoolDirectoryEntry();
    const contextReader = vi.spyOn(binding.hostClient, "getRequestContext");
    const clientSubscriptions = trackClientSubscriptions(binding.hostClient);
    const capabilityReads = vi.spyOn(
      durablePoolTransport,
      "readReadyDurablePoolHandshake",
    );
    const readinessSubscriptions = vi.spyOn(
      poolReadiness,
      "subscribeRemoteSessionReadiness",
    );
    act(() => canvas.setPoolDirectoryEntryForTest?.(null));
    createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "missing-pool-capability-row" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    expect(contextReader).not.toHaveBeenCalled();
    expect(capabilityReads).not.toHaveBeenCalled();
    // The cover and sandbox setup stream also observe the requester identity.
    expect(clientSubscriptions.activeCount()).toBe(4);
    expect(clientSubscriptions.registrations).toHaveBeenCalledTimes(4);
    // Existing host/owner observers include the bound computer reachability read.
    expect(readinessSubscriptions).toHaveBeenCalledTimes(10);

    act(() => canvas.setPoolDirectoryEntryForTest?.(entry));
    await waitFor(() => expect(capabilityReads).toHaveBeenCalled());
    expect(contextReader).toHaveBeenCalled();
    expect(clientSubscriptions.activeCount()).toBe(5);
    expect(clientSubscriptions.registrations).toHaveBeenCalledTimes(5);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(11);
  });

  it("reads a relevant pool's missing auth context without registering capability listeners", async () => {
    const binding = fixtureState.accountBinding;
    if (binding === null) throw new Error("expected the host runtime binding");
    const client = binding.hostClient;
    const entry = currentPoolDirectoryEntry();
    const contextReader = vi.spyOn(client, "getRequestContext");
    const clientSubscriptions = trackClientSubscriptions(client);
    const capabilityReads = vi.spyOn(
      durablePoolTransport,
      "readReadyDurablePoolHandshake",
    );
    const readinessSubscriptions = vi.spyOn(
      poolReadiness,
      "subscribeRemoteSessionReadiness",
    );
    client.setRequestContext(null);
    act(() => canvas.setPoolDirectoryEntryForTest?.(null));
    createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "missing-pool-auth-context" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    expect(contextReader).not.toHaveBeenCalled();
    expect(capabilityReads).not.toHaveBeenCalled();
    expect(clientSubscriptions.activeCount()).toBe(4);
    expect(clientSubscriptions.registrations).toHaveBeenCalledTimes(4);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(10);

    act(() => canvas.setPoolDirectoryEntryForTest?.(entry));
    await waitFor(() => expect(contextReader).toHaveBeenCalled());
    expect(capabilityReads).not.toHaveBeenCalled();
    expect(clientSubscriptions.activeCount()).toBe(4);
    expect(clientSubscriptions.registrations).toHaveBeenCalledTimes(4);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(10);
  });

  it("asks for no part of a held head once the chat is set aside", async () => {
    const pending = await startDeferredPoolCopyRead("held-head-set-aside");
    const fixture = fixtureState.cloudResolverFixture;
    if (fixture === null)
      throw new Error("expected the published chat fixture");

    act(() => markCanvasChatSetAside());
    expect(
      await screen.findByText(
        "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
      ),
    ).not.toBeNull();
    pending.deferred.resolve(servingBehaviour(fixture).resolve());
    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);

    expect(cloudPartRequests).toEqual([]);
  });

  it("starts no owner read beside the copy of a chat set aside when its owner returns", async () => {
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    const authority = createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    const node = { ...OWNER_NODE, instanceId: "owner-return-set-aside" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);
    expect(await screen.findByText("here is the change")).not.toBeNull();

    act(() => markCanvasChatSetAside());
    expect(
      await screen.findByText(
        "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
      ),
    ).not.toBeNull();
    const callbacksBeforeOwnerReturns = canvas.canvasStreamCallbacks.length;

    act(() => restoreCanvasOwner(authority));
    await advanceLegendListTime(0);

    expect(canvas.canvasStreamCallbacks).toHaveLength(
      callbacksBeforeOwnerReturns,
    );
  });

  it("reopens no refused pool reader of a chat set aside when the pool answers a new handshake", async () => {
    createCanvasAuthority("dead");
    await clearChatPartCache(undefined);
    const node = { ...OWNER_NODE, instanceId: "pool-handshake-set-aside" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);
    const poolHandle = await waitForCanvasHandle(node, "pool");
    const poolCallbacks = canvas.canvasStreamCallbacks.at(0);
    const poolHandshake = canvas.poolSessionFixtures.at(0)?.currentHandshake();
    const onPoolStreamHandshake = poolCallbacks?.onPoolStreamHandshake;
    if (
      poolCallbacks === undefined ||
      poolHandshake === null ||
      poolHandshake === undefined ||
      onPoolStreamHandshake === undefined
    ) {
      throw new Error("expected the pool stream and its handshake");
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
    expect(await screen.findByText("here is the change")).not.toBeNull();

    act(() => markCanvasChatSetAside());
    expect(
      await screen.findByText(
        "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
      ),
    ).not.toBeNull();
    const callbacksBeforeHandshake = canvas.canvasStreamCallbacks.length;

    await renegotiateCurrentPoolSession(chatSubscribeV18.schemaVersion);
    await advanceLegendListTime(0);

    expect(canvas.canvasStreamCallbacks).toHaveLength(callbacksBeforeHandshake);
  });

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
          name: "Retry original computer",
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
        content,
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
    expect(
      screen.queryByRole("button", { name: "Retry original computer" }),
    ).toBeNull();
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
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry original computer" }),
    );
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

  it("does not report a computer owner probe failure before the copy is adopted", async () => {
    const pending = await startDeferredPoolCopyRead(
      "owner-probe-fails-before-adoption",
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
