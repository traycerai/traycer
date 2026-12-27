import {
  cloudPartRequests,
  cloudResolverRequests,
  installPublishedChatTileHooks,
  runtime,
  runtimeClient,
  mockUseHostReachability,
  LEGACY_TEAM_SANDBOX_HOST_ID,
  mountPublishedChatCanvas,
  cloudChatList,
  environments,
  fixtureState,
  mockUseChatReplicaRead,
  replicaAbsent,
  replicaFailed,
  replicaNotFetched,
  poolWindowSkeleton,
  poolWindowSnapshot,
  transcriptQueryTestState,
} from "./published-chat-tile-test-support";

import {
  act,
  fireEvent,
  renderHook,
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
import type { ResolveCloudChatHeadResponseV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import { openThread } from "@/lib/bots-in-tasks/open-task-pane";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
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
import { createElement, type ReactNode } from "react";
import { useOpenCloudTaskChat } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { queryClient as appQueryClient } from "@/lib/query-client";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicCanvasTileRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import {
  setDefaultDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const UNWRITTEN_PUBLISHED_BOT_CASE =
  "lets an unwritten published bot's eye change the device default";

installPublishedChatTileHooks((testName) =>
  testName.endsWith(UNWRITTEN_PUBLISHED_BOT_CASE)
    ? { setDetailedChoice: false, seedOwnerRecord: false }
    : {},
);

const KEPT_MESSAGE = {
  role: "user",
  messageId: "kept-message",
  sender: { type: "user", userId: "u-1" },
  message: {
    kind: "user",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "image-1",
                fileName: "shot.png",
                b64content: null,
                hash: "a".repeat(64),
                mimeType: "image/png",
                size: 3,
              },
            },
            { type: "text", text: "Kept in the old room" },
          ],
        },
      ],
    },
    browserAnnotations: [],
  },
  timestamp: 1,
  sessionAnchor: null,
};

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
    FATAL_OWNER_STORE_REFUSAL,
    createCanvasAuthority,
    currentPoolDirectoryEntry,
    deliverWindow,
    expectOnePoolFailureNotification,
    FATAL_INDEX_UNAVAILABLE,
    installRealPoolChatTransport,
    installRealPoolTransportForFirstStream,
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

  /**
   * Traycer cloud lists the chat without content, and a computer answers the
   * second read with a text and an image. Returns the hosts asked for the chat
   * and those asked for the image.
   */
  function answerWithoutContent(messages: ReadonlyArray<typeof KEPT_MESSAGE>): {
    readonly replicaHosts: string[];
    readonly imageHosts: string[];
  } {
    const published = fixtureState.cloudResolverFixture;
    const messenger = runtime.messenger;
    const binding = fixtureState.accountBinding;
    if (published === null || messenger === null || binding === null) {
      throw new Error("expected the published chat and the test hosts");
    }
    // The image is asked for through the binding's client.
    vi.spyOn(binding.hostClient, "createRequesterForHostId").mockImplementation(
      (hostId) => runtimeClient().createRequesterForHostId(hostId),
    );
    fixtureState.cloudResolverDeferred = {
      promise: Promise.resolve({
        chat: published.summary,
        outcome: { status: "unpublished" },
      }),
      resolve: () => undefined,
    };
    transcriptQueryTestState.useRealReplicaRead = true;
    const replicaHosts: string[] = [];
    const imageHosts: string[] = [];
    const request = messenger.request.bind(messenger);
    const spy = vi
      .spyOn(messenger, "request")
      .mockImplementation((method, params, options) => {
        if (method === "epic.listCloudChats") {
          return Promise.resolve({ chats: [published.summary] });
        }
        const { hostId } = options.authority.endpoint;
        if (method === "epic.readChatAttachment") {
          imageHosts.push(hostId);
          return Promise.resolve({ ok: false, reason: "missing" });
        }
        if (method !== "epic.chatReplicaRead") {
          return request(method, params, options);
        }
        replicaHosts.push(hostId);
        return Promise.resolve({
          outcome: {
            status: "ok",
            chat: {
              chatId: OWNER_NODE.id,
              title: OWNER_NODE.name,
              userId: "u-1",
              hostId: OWNER_NODE.hostId,
              createdAt: 1,
              updatedAt: 2,
            },
            messages,
            events: [],
          },
        });
      });
    onTestFinished(() => spy.mockRestore());
    return { replicaHosts, imageHosts };
  }

  function setThreadAuthority(hostId: string, userId: string): void {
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

  it("shows the unavailable(no-evidence) history notice with Report on a published copy resolved via epic.resolveCloudChatHead@1.3", async () => {
    if (fixtureState.cloudResolverFixture === null) {
      throw new Error("expected cloudResolverFixture");
    }
    mockUseHostReachability.mockImplementation((hostId) =>
      hostId === OWNER_NODE.hostId
        ? {
            status: "unreachable",
            hostLabel: "Owner's computer",
            unavailability: "offline",
            hostKind: "remote",
          }
        : {
            status: "reachable",
            hostLabel: "Pool",
          },
    );
    fixtureState.cloudResolverFixture = {
      ...fixtureState.cloudResolverFixture,
      summary: {
        ...fixtureState.cloudResolverFixture.summary,
        chatKind: "bot" as const,
        oldHistory: {
          version: 1,
          state: "unavailable" as const,
          reason: "no-evidence" as const,
        },
      },
    };
    const publishedNode = {
      ...publishedCanvasChat(POOL_ID),
      instanceId: "published-copy-history-unavailable",
    };
    transcriptQueryTestState.useRealChatSessionView = true;
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);
    await screen.findByTestId("chat-tile");

    const notice = await screen.findByTestId("chat-history-issue-notice");
    expect(notice.getAttribute("data-state")).toBe("unavailable");
    expect(notice.textContent).toContain("can't be forked or cloned");
  });

  it(UNWRITTEN_PUBLISHED_BOT_CASE, async () => {
    mockUseHostReachability.mockImplementation((hostId) =>
      hostId === OWNER_NODE.hostId
        ? {
            status: "unreachable",
            hostLabel: "Owner's computer",
            unavailability: "offline",
            hostKind: "remote",
          }
        : {
            status: "reachable",
            hostLabel: "Pool",
          },
    );
    const published = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [],
    });
    fixtureState.cloudResolverFixture = {
      ...published,
      summary: {
        ...published.summary,
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
      },
    };
    setDefaultDetailedView(true);
    const publishedNode = {
      ...publishedCanvasChat(POOL_ID),
      instanceId: "published-unwritten-default-bot",
    };
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);
    await screen.findByTestId("chat-tile");

    const defaultView = renderHook(() => useDefaultDetailedView());
    const eye = await screen.findByRole("button", {
      name: "Leave detailed view",
    });
    fireEvent.click(eye);

    expect.soft(defaultView.result.current).toBe(false);
    const remainingEye = screen.queryByTestId("courier-detailed-view-toggle");
    expect.soft(remainingEye).not.toBeNull();
    expect.soft(remainingEye?.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps the displayed published transcript readable while retrying a pending history read", async () => {
    if (fixtureState.cloudResolverFixture === null) {
      throw new Error("expected cloudResolverFixture");
    }
    mockUseHostReachability.mockImplementation((hostId) =>
      hostId === OWNER_NODE.hostId
        ? {
            status: "unreachable",
            hostLabel: "Owner's computer",
            unavailability: "offline",
            hostKind: "remote",
          }
        : {
            status: "reachable",
            hostLabel: "Pool",
          },
    );
    const baseFixture = fixtureState.cloudResolverFixture;
    fixtureState.cloudResolverFixture = {
      ...baseFixture,
      summary: {
        ...baseFixture.summary,
        chatKind: "bot" as const,
        oldHistory: undefined,
      },
    };
    const publishedNode = {
      ...publishedCanvasChat(POOL_ID),
      instanceId: "published-copy-history-pending-retry",
    };
    transcriptQueryTestState.useRealCloudTranscript = true;
    transcriptQueryTestState.useRealChatSessionView = true;
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);
    expect(await screen.findByText("here is the change")).not.toBeNull();

    const notice = await screen.findByTestId("chat-history-issue-notice");
    expect(notice.getAttribute("data-state")).toBe("pending");
    const headReadsBeforeRetry = cloudResolverRequests.length;

    let resolveNextHead:
      | ((response: ResolveCloudChatHeadResponseV13) => void)
      | null = null;
    const nextHeadPromise = new Promise<ResolveCloudChatHeadResponseV13>(
      (resolve) => {
        resolveNextHead = resolve;
      },
    );
    fixtureState.cloudResolverDeferred = {
      promise: nextHeadPromise,
      resolve: (response) => {
        resolveNextHead?.(response);
      },
    };

    fireEvent.click(screen.getByTestId("chat-history-retry"));
    await waitFor(() => {
      expect(cloudResolverRequests.length).toBeGreaterThan(
        headReadsBeforeRetry,
      );
    });
    // The already displayed transcript remains mounted while the retry read is in flight.
    expect(screen.queryByText("here is the change")).not.toBeNull();
    expect(
      screen.queryByTestId(`published-chat-tile-load-${publishedNode.id}`),
    ).toBeNull();

    const settledFixture = {
      ...baseFixture,
      summary: {
        ...baseFixture.summary,
        chatKind: "bot" as const,
        oldHistory: {
          version: 1 as const,
          state: "unfolded" as const,
        },
      },
    };
    fixtureState.cloudResolverFixture = settledFixture;
    fixtureState.cloudResolverDeferred = null;
    act(() => {
      resolveNextHead?.(servingBehaviour(settledFixture).resolve());
    });
    await advanceLegendListTime(0);

    await waitFor(() => {
      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
    });
    expect(screen.queryByText("here is the change")).not.toBeNull();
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

  it("continues reading a published chat through the reachable pool after B takes service", async () => {
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    const authority = createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const readsByHost = recordPublishedReadResponders();
    openCanvasChat({ ...OWNER_NODE, instanceId: "pool-to-b-copy" });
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
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    const authority = createCanvasAuthority("ready");
    await act(async () => authority.serveFromB());
    markCanvasOwnerDead(authority);
    expect(authority.authority.engine.snapshot()).toMatchObject({
      effectiveHostId: "host-1",
      servingPeer: { kind: "computer", hostId: "host-1" },
    });
    handleHostIds.set(canvas.session, "host-1");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    await clearChatPartCache(undefined);
    const readsByHost = recordPublishedReadResponders();
    openCanvasChat({ ...OWNER_NODE, instanceId: "b-before-a-drop-copy" });
    renderCanvas();
    await advanceLegendListTime(0);

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(readsByHost).toContain(POOL_ID);
    expect(readsByHost).not.toContain(OWNER_NODE.hostId);
    expect(readsByHost).not.toContain("host-1");
  });

  /** Opens a chat whose computer is unreachable and that has no local record. */
  async function openUnreachableChat(node: EpicCanvasTileRef): Promise<void> {
    handleHostIds.set(canvas.session, OWNER_NODE.hostId);
    canvas.sessionClientHostId = OWNER_NODE.hostId;
    canvas.session.store.setState({ chats: { allIds: [], byId: {} } });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Ada's Mac",
    });
    await clearChatPartCache(undefined);
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);
  }

  it("asks the serving computer for a chat Traycer cloud holds without content while its owner is unreachable", async () => {
    const authority = createCanvasAuthority("ready");
    await act(async () => authority.serveFromB());
    markCanvasOwnerDead(authority);
    const { replicaHosts, imageHosts } = answerWithoutContent([KEPT_MESSAGE]);
    await openUnreachableChat(publishedCanvasChat(POOL_ID));

    expect(await screen.findByText("Kept in the old room")).not.toBeNull();
    expect(screen.queryByText("Not published yet")).toBeNull();
    expect(replicaHosts).toEqual(["host-1"]);
    await waitFor(() =>
      expect(new Set(imageHosts)).toEqual(new Set(["host-1"])),
    );
  });

  it("asks the first computer that serves the app and keeps its text once that computer is gone and another serves", async () => {
    const authority = createCanvasAuthority("dead");
    const { replicaHosts } = answerWithoutContent([KEPT_MESSAGE]);
    await openUnreachableChat(publishedCanvasChat(POOL_ID));
    expect(await screen.findByText("Not published yet")).not.toBeNull();
    expect(replicaHosts).toEqual([]);

    await act(async () => authority.serveFromB());
    expect(await screen.findByText("Kept in the old room")).not.toBeNull();
    expect(replicaHosts).toEqual(["host-1"]);

    act(() => authority.loseB());
    expect(authority.authority.engine.snapshot().servingPeer).toEqual({
      kind: "pool",
    });
    await advanceLegendListTime(0);
    expect(screen.queryByText("Kept in the old room")).not.toBeNull();
    expect(replicaHosts).toEqual(["host-1"]);

    act(() => authority.serveFromC());
    expect(authority.authority.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: LEGACY_TEAM_SANDBOX_HOST_ID,
    });
    await advanceLegendListTime(0);
    expect(screen.queryByText("Kept in the old room")).not.toBeNull();
    expect(replicaHosts).toEqual(["host-1"]);
  });

  it("keeps asking the computer a copy's tab is bound to", async () => {
    const authority = createCanvasAuthority("ready");
    await act(async () => authority.serveFromB());
    markCanvasOwnerDead(authority);
    const { replicaHosts } = answerWithoutContent([KEPT_MESSAGE]);
    await openUnreachableChat(publishedCanvasChat(LEGACY_TEAM_SANDBOX_HOST_ID));

    expect(await screen.findByText("Kept in the old room")).not.toBeNull();
    expect(replicaHosts).toEqual([LEGACY_TEAM_SANDBOX_HOST_ID]);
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
    // Existing host/owner observers include the two reads of whether the
    // bound computer can be reached: the tile's and its images'.
    expect(readinessSubscriptions).toHaveBeenCalledTimes(12);

    act(() => canvas.setPoolDirectoryEntryForTest?.(entry));
    await waitFor(() => expect(capabilityReads).toHaveBeenCalled());
    expect(contextReader).toHaveBeenCalled();
    expect(clientSubscriptions.activeCount()).toBe(5);
    expect(clientSubscriptions.registrations).toHaveBeenCalledTimes(5);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(13);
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
    expect(readinessSubscriptions).toHaveBeenCalledTimes(12);

    act(() => canvas.setPoolDirectoryEntryForTest?.(entry));
    await waitFor(() => expect(contextReader).toHaveBeenCalled());
    expect(capabilityReads).not.toHaveBeenCalled();
    expect(clientSubscriptions.activeCount()).toBe(4);
    expect(clientSubscriptions.registrations).toHaveBeenCalledTimes(4);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(12);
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

  describe("a row pressed while the chat's computer refuses the task", () => {
    /** The task as the press finds it: its session open, served by another computer. */
    function registerTask(sessionHostId: string): void {
      // The open reads the computers' builds off the window's connection
      // registry, which the app fills from the same directory as the tiles.
      const binding = fixtureState.accountBinding;
      if (binding === null) throw new Error("expected the test hosts");
      installHostConnectionRegistrySource({
        directory: {
          findById: (hostId) => binding.directory.findById(hostId),
          onDirectoryChanged: (listener) =>
            binding.directory.onChange(listener),
        },
        leases: null,
      });
      const session = { ...canvas.session, hostId: sessionHostId };
      for (const handle of [canvas.session, session])
        handleHostIds.set(handle, sessionHostId);
      canvas.sessionClientHostId = sessionHostId;
      const registry = __getOpenEpicRegistryForTests();
      registry.acquire(TASK_ID, () => session);
      onTestFinished(() => {
        registry.disposeAll();
        appQueryClient.clear();
        resetHostOlderThanDataRefusalsForTests();
      });
    }

    /** Traycer cloud's list row for the chat, with or without a head. */
    function listChat(headSha256: string | null): void {
      const published = fixtureState.cloudResolverFixture;
      if (published === null) throw new Error("expected the published chat");
      const summary = { ...published.summary, headSha256 };
      fixtureState.cloudResolverFixture = { ...published, summary };
      cloudChatList.rows = [summary];
      appQueryClient.setQueryData(
        cloudChatListQueryKey({
          hostId: handleHostIds.get(canvas.session) ?? canvas.session.hostId,
          viewerUserId: cloudChatViewerIdSnapshot(),
          taskId: TASK_ID,
        }),
        { chats: [summary] },
      );
      if (headSha256 === null) {
        canvas.session.store.setState({ chatRecordHeads: {} });
      }
    }

    /** The list row of the chat's published copy, as Traycer cloud holds it. */
    function listPublishedChat(): void {
      const published = fixtureState.cloudResolverFixture;
      if (published === null) throw new Error("expected the published chat");
      listChat(published.summary.headSha256 ?? null);
    }

    function refuse(): void {
      act(() =>
        recordHostOlderThanDataRefusal({
          hostId: OWNER_NODE.hostId,
          epicId: TASK_ID,
          // A refusal holds for the build it was made against.
          hostVersion:
            fixtureState.accountBinding?.directory.findById(OWNER_NODE.hostId)
              ?.version ?? null,
          now: 1,
        }),
      );
    }

    /** The task panel's own row for the chat, as the list states it now. */
    async function pressRow(): Promise<void> {
      const [listed] = cloudChatList.rows;
      const binding = fixtureState.accountBinding;
      if (binding === null) {
        throw new Error("expected the published chat and the test hosts");
      }
      const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
        createElement(
          HostRuntimeContext.Provider,
          { value: binding },
          createElement(
            EpicSessionContext,
            { value: canvas.session },
            props.children,
          ),
        );
      const row = renderHook(() => useOpenCloudTaskChat(TASK_ID, null), {
        wrapper,
      });
      act(() => row.result.current(listed, "Their bot", "side"));
      row.unmount();
      await advanceLegendListTime(0);
    }

    /** Every tab of the task, in pane and slot order. */
    function tabs(): ReadonlyArray<EpicCanvasTileRef | undefined> {
      const state = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
      return collectPanes(state?.root ?? null).flatMap((pane) =>
        pane.tabInstanceIds.map((id) => state?.tilesByInstanceId[id]),
      );
    }

    it("keeps a copy read from a computer on screen when the cloud holds no content", async () => {
      // The computer that refuses is up: an away one is not held to it.
      createCanvasAuthority("ready");
      registerTask(OWNER_NODE.hostId);
      listChat(null);
      const { replicaHosts } = answerWithoutContent([KEPT_MESSAGE]);
      const copy = publishedCanvasChat(LEGACY_TEAM_SANDBOX_HOST_ID);
      canvas.session.store.setState({ chats: { allIds: [], byId: {} } });
      mockUseHostReachability.mockReturnValue({
        status: "unreachable",
        hostLabel: "Ada's Mac",
      });
      await clearChatPartCache(undefined);
      openCanvasChat(copy);
      renderCanvas();
      await advanceLegendListTime(0);
      expect(await screen.findByText("Kept in the old room")).not.toBeNull();
      refuse();

      await pressRow();

      expect(tabs()).toMatchObject([copy]);
      expect(screen.getByText("Kept in the old room")).not.toBeNull();
      expect(replicaHosts).toEqual([LEGACY_TEAM_SANDBOX_HOST_ID]);
    });

    it("keeps a copy that is drawn with no message in it when none is published", async () => {
      createCanvasAuthority("ready");
      registerTask(OWNER_NODE.hostId);
      listChat(null);
      const { replicaHosts } = answerWithoutContent([]);
      const copy = publishedCanvasChat(LEGACY_TEAM_SANDBOX_HOST_ID);
      canvas.session.store.setState({ chats: { allIds: [], byId: {} } });
      mockUseHostReachability.mockReturnValue({
        status: "unreachable",
        hostLabel: "Ada's Mac",
      });
      await clearChatPartCache(undefined);
      openCanvasChat(copy);
      renderCanvas();
      await advanceLegendListTime(0);
      expect(await screen.findByTestId("chat-tile")).not.toBeNull();
      expect(screen.queryByText("Not published yet")).toBeNull();
      expect(replicaHosts).toEqual([LEGACY_TEAM_SANDBOX_HOST_ID]);
      refuse();

      await pressRow();

      expect(tabs()).toMatchObject([copy]);
    });

    it("puts the published copy in the place of a live tab that loaded nothing, once, and the live tab back once cleared", async () => {
      environments.pool = false;
      registerTask(LEGACY_TEAM_SANDBOX_HOST_ID);
      listPublishedChat();
      await clearChatPartCache(undefined);
      const node = { ...OWNER_NODE, instanceId: "refused-before-loading" };
      openCanvasChat(node);
      const first = renderCanvas();
      await advanceLegendListTime(0);
      const handle = await waitForCanvasHandle(node, "owner");
      act(() => {
        canvas.canvasStreamCallbacks[0].onConnectionStatus(
          "closed",
          FATAL_OWNER_STORE_REFUSAL,
          null,
          null,
        );
      });
      await advanceLegendListTime(0);
      expect(handle.store.getState().fatalClose?.code).toBe(
        "HOST_OLDER_THAN_DATA",
      );
      expect(tabs()).toMatchObject([node]);

      await pressRow();

      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(tabs()).toMatchObject([{ type: "published-chat" }]);
      const [copy] = tabs();

      first.unmount();
      renderCanvas();
      await advanceLegendListTime(0);

      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(tabs()).toEqual([copy]);

      act(resetHostOlderThanDataRefusalsForTests);
      await pressRow();

      expect(tabs()).toMatchObject([{ type: "chat", id: OWNER_NODE.id }]);
    });

    it("leaves a live tab whose stream closed on something other than the refusal", async () => {
      environments.pool = false;
      registerTask(LEGACY_TEAM_SANDBOX_HOST_ID);
      listPublishedChat();
      await clearChatPartCache(undefined);
      // The canvas puts the copy in this tab's body, and its read stays out.
      fixtureState.cloudResolverDeferred = {
        promise: new Promise<never>(() => undefined),
        resolve: () => undefined,
      };
      const node = { ...OWNER_NODE, instanceId: "closed-otherwise" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      const handle = await waitForCanvasHandle(node, "owner");
      act(() => {
        canvas.canvasStreamCallbacks[0].onConnectionStatus(
          "closed",
          FATAL_INDEX_UNAVAILABLE,
          null,
          null,
        );
      });
      await advanceLegendListTime(0);
      expect(handle.store.getState().fatalClose?.code).toBe(
        "CHAT_INDEX_UNAVAILABLE",
      );
      refuse();
      await advanceLegendListTime(0);

      await pressRow();

      expect(tabs()).toMatchObject([node]);
    });

    it("puts the published copy in the place of a live tab whose own substituted copy found none", async () => {
      createCanvasAuthority("ready");
      registerTask(LEGACY_TEAM_SANDBOX_HOST_ID);
      listPublishedChat();
      await clearChatPartCache(undefined);
      // Neither Traycer cloud nor the computer's own copy has the chat.
      const published = fixtureState.cloudResolverFixture;
      if (published === null) throw new Error("expected the published chat");
      fixtureState.cloudResolverDeferred = {
        promise: Promise.resolve({
          chat: published.summary,
          outcome: { status: "unpublished" },
        }),
        resolve: () => undefined,
      };
      mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
      // Refused before the tab is drawn, so no live view of it ever is.
      refuse();
      const node = { ...OWNER_NODE, instanceId: "substituted-from-the-start" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      expect(
        await screen.findByText("Not published yet", { exact: false }),
      ).not.toBeNull();
      expect(canvas.canvasStreamCallbacks).toHaveLength(0);

      await pressRow();

      expect(tabs()).toMatchObject([{ type: "published-chat" }]);
    });

    /**
     * A live tab of the viewer's own chat on a computer in a build with no
     * pool, loaded with `snapshot`, then closed by the computer's refusal.
     */
    async function openLoadedLiveChat(
      snapshot: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
    ): Promise<EpicCanvasTileRef> {
      environments.pool = false;
      registerTask(LEGACY_TEAM_SANDBOX_HOST_ID);
      listPublishedChat();
      await clearChatPartCache(undefined);
      const node = { ...OWNER_NODE, instanceId: "refused-after-loading" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      await waitForCanvasHandle(node, "owner");
      act(() => {
        const callbacks = canvas.canvasStreamCallbacks[0];
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(snapshot);
        callbacks.onSkeletonChunk(poolWindowSkeleton(snapshot));
      });
      await advanceLegendListTime(0);
      return node;
    }

    async function closeWithRefusal(): Promise<void> {
      act(() => {
        canvas.canvasStreamCallbacks[0].onConnectionStatus(
          "closed",
          FATAL_OWNER_STORE_REFUSAL,
          null,
          null,
        );
      });
      await advanceLegendListTime(0);
      refuse();
    }

    it.each([
      { editing: true, row: "the panel's" as const },
      { editing: false, row: "the panel's" as const },
      { editing: true, row: "the task's own" as const },
    ])(
      "keeps a loaded live tab in front, with its transcript, on $row row, edit open: $editing",
      async ({ editing, row }) => {
        const loaded = poolWindowSnapshot(
          "u-1",
          "Sent before the refusal",
          OWNER_NODE.hostId,
        );
        const node = await openLoadedLiveChat({
          ...loaded,
          snapshot: {
            ...loaded.snapshot,
            access: { role: "owner", ownerUserId: "u-1", canAct: true },
            chatRole: { kind: "bot" },
            accessVerdict: { kind: "allowed" },
            publication: { kind: "published" },
          },
        });
        expect(
          await screen.findByText("Sent before the refusal"),
        ).not.toBeNull();
        if (editing) {
          // Radix's menu opens on pointerdown, not on the click.
          fireEvent.pointerDown(
            screen.getByRole("button", { name: "Message actions" }),
            { button: 0 },
          );
          fireEvent.keyDown(screen.getByRole("menuitem", { name: "Edit" }), {
            key: "Enter",
          });
          const editor = await screen.findByRole("textbox", {
            name: "Edit message",
          });
          fireEvent.paste(editor, {
            clipboardData: {
              files: [],
              items: [],
              types: ["text/plain"],
              getData: (type: string) =>
                type === "text/plain" ? "and changed " : "",
            },
          });
          await advanceLegendListTime(0);
          expect(editor.textContent).toContain("and changed");
        }
        await closeWithRefusal();

        if (row === "the panel's") {
          await pressRow();
        } else {
          act(() =>
            openThread(
              TASK_ID,
              {
                id: OWNER_NODE.id,
                title: "Pool served chat",
                hostId: OWNER_NODE.hostId,
                userId: "u-1",
              },
              null,
            ),
          );
          await advanceLegendListTime(0);
        }

        expect(tabs()).toMatchObject([node]);
        expect(screen.getByTestId("chat-tile").textContent).toContain(
          "Sent before the refusal",
        );
        if (editing) {
          expect(
            screen.getByRole("textbox", { name: "Edit message" }).textContent,
          ).toContain("and changed");
        }
      },
    );

    it("keeps a live tab with nothing in its transcript while a queued message's edit is open", async () => {
      const loaded = poolWindowSnapshot("u-1", "unused", OWNER_NODE.hostId);
      const node = await openLoadedLiveChat({
        ...loaded,
        snapshot: {
          ...loaded.snapshot,
          access: { role: "owner", ownerUserId: "u-1", canAct: true },
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          rowCount: 0,
          tail: { fromOrdinal: 0, messages: [], events: [] },
          queue: {
            status: "idle",
            items: [
              {
                kind: "prompt",
                queueItemId: "queued-1",
                messageId: "queued-1-message",
                message: {
                  kind: "user",
                  content: {
                    type: "doc",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Waiting its turn" }],
                      },
                    ],
                  },
                  browserAnnotations: [],
                },
                sender: { type: "user", userId: "u-1" },
                settings: {
                  ultracode: false,
                  harnessId: "codex",
                  model: "codex-test",
                  permissionMode: "supervised",
                  reasoningEffort: "medium",
                  serviceTier: null,
                  agentMode: "epic",
                  profileId: null,
                },
                accountContext: { type: "PERSONAL" },
                sentFromHostId: null,
                delivery: "next_turn",
                status: "pending",
                targetTurnId: null,
                steerRequest: null,
                fallbackReason: null,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          },
        },
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit queued message" }),
      );
      await advanceLegendListTime(0);
      await closeWithRefusal();
      const drawn = screen.getByTestId("chat-tile").textContent;
      expect(drawn).toContain("Waiting its turn");

      await pressRow();

      expect(tabs()).toMatchObject([node]);
      expect(screen.getByTestId("chat-tile").textContent).toContain(
        "Waiting its turn",
      );
    });

    /** Has the cloud name another computer as that of the chat it serves. */
    function answerWithAnotherComputersChat(): void {
      const messenger = runtime.messenger;
      if (messenger === null) throw new Error("expected the test host");
      const request = messenger.request.bind(messenger);
      const spy = vi
        .spyOn(messenger, "request")
        .mockImplementation(async (method, params, options) => {
          const answer = await request(method, params, options);
          if (method !== "epic.resolveCloudChatHead" || !("chat" in answer))
            return answer;
          const chat = answer.chat;
          if (chat === null || typeof chat !== "object") return answer;
          return {
            ...answer,
            chat: { ...chat, ownerHostId: "the-persons-other-computer" },
          };
        });
      onTestFinished(() => spy.mockRestore());
    }

    /**
     * A copy of `ownerUserId`'s chat opened while the chat's computer, which is
     * up, refuses the task, for a chat the list states no copy of.
     */
    async function openRefusedCopy(
      ownerUserId: string,
      cloud: "holds none" | "holds another computer's",
    ): Promise<PublishedChatTileRef> {
      createCanvasAuthority("ready");
      registerTask(LEGACY_TEAM_SANDBOX_HOST_ID);
      const withContent = fixtureState.cloudResolverFixture;
      listChat(null);
      const published = fixtureState.cloudResolverFixture;
      if (published === null) throw new Error("expected the published chat");
      const summary = {
        ...published.summary,
        identity: { ...published.summary.identity, ownerUserId },
      };
      // The cloud answers for the viewer's chat, whoever's is asked for, so
      // another person's copy cannot be identified.
      if (cloud === "holds another computer's") {
        fixtureState.cloudResolverFixture = withContent;
        answerWithAnotherComputersChat();
      } else if (ownerUserId === published.summary.identity.ownerUserId) {
        fixtureState.cloudResolverDeferred = {
          promise: Promise.resolve({
            chat: published.summary,
            outcome: { status: "unpublished" },
          }),
          resolve: () => undefined,
        };
        fixtureState.cloudResolverFixture = { ...published, summary };
      }
      cloudChatList.rows = [summary];
      appQueryClient.setQueryData(
        cloudChatListQueryKey({
          hostId: LEGACY_TEAM_SANDBOX_HOST_ID,
          viewerUserId: cloudChatViewerIdSnapshot(),
          taskId: TASK_ID,
        }),
        { chats: [summary] },
      );
      await clearChatPartCache(undefined);
      const copy = makePublishedChatTileRef({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId,
        ownerHostId: OWNER_NODE.hostId,
        name: "Published pool chat",
        hostId: LEGACY_TEAM_SANDBOX_HOST_ID,
      });
      refuse();
      openCanvasChat(copy);
      renderCanvas();
      await advanceLegendListTime(0);
      return copy;
    }

    it.each([
      {
        whose: "the viewer's chat that found none",
        ownerUserId: "u-1",
        cloud: "holds none" as const,
        says: "Not published yet",
      },
      {
        whose: "another person's chat that found none",
        ownerUserId: "u-2",
        cloud: "holds none" as const,
        says: "could not be identified",
      },
      {
        whose: "a chat the cloud answers with another computer's",
        ownerUserId: "u-1",
        cloud: "holds another computer's" as const,
        says: "Not published yet",
      },
    ])(
      "puts the live tab in the place of a copy of $whose",
      async ({ ownerUserId, cloud, says }) => {
        mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
        await openRefusedCopy(ownerUserId, cloud);
        expect(await screen.findByText(says, { exact: false })).not.toBeNull();

        await pressRow();

        expect(tabs()).toMatchObject([
          { type: "chat", id: OWNER_NODE.id, hostId: OWNER_NODE.hostId },
        ]);
      },
    );

    it("reads again at a press once a copy that found none is published, and not for a copy that can be read", async () => {
      mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
      const headSha256 = fixtureState.cloudResolverFixture?.summary.headSha256;
      if (headSha256 === undefined)
        throw new Error("expected the published chat");
      const copy = await openRefusedCopy("u-1", "holds none");
      expect(
        await screen.findByText("Not published yet", { exact: false }),
      ).not.toBeNull();
      expect(cloudResolverRequests).toHaveLength(1);
      // Published since, with no record head to say so to the open tab.
      fixtureState.cloudResolverDeferred = null;
      listChat(headSha256);
      await advanceLegendListTime(0);
      expect(cloudResolverRequests).toHaveLength(1);

      await pressRow();

      expect(tabs()).toMatchObject([
        { type: "published-chat", instanceId: copy.instanceId },
      ]);
      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(cloudResolverRequests).toHaveLength(2);

      await pressRow();

      expect(tabs()).toMatchObject([{ instanceId: copy.instanceId }]);
      expect(cloudResolverRequests).toHaveLength(2);
    });

    it.each([
      {
        read: "got no answer",
        replica: replicaFailed("RPC_ERROR"),
        wait: true,
      },
      { read: "is still out", replica: replicaNotFetched(), wait: false },
    ])(
      "opens the live tab beside a copy that found none and whose next read $read",
      async (row) => {
        mockUseChatReplicaRead.mockReturnValue(replicaAbsent());
        const copy = await openRefusedCopy("u-1", "holds none");
        expect(
          await screen.findByText("Not published yet", { exact: false }),
        ).not.toBeNull();
        expect(cloudResolverRequests).toHaveLength(1);
        mockUseChatReplicaRead.mockReturnValue(row.replica);
        // A new record head starts the next read.
        act(() =>
          canvas.session.store.setState({
            chatRecordHeads: {
              [chatRecordKey("u-1", OWNER_NODE.hostId, OWNER_NODE.id)]: {
                headSha256: "b".repeat(64),
                throughRecordSeq: 2,
                publishedAt: 3,
              },
            },
          }),
        );
        await advanceLegendListTime(0);
        if (row.wait) await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
        expect(cloudResolverRequests).toHaveLength(2);
        expect(screen.queryByText("Not published yet")).toBeNull();

        await pressRow();

        expect(tabs()).toMatchObject([
          copy,
          { type: "chat", id: OWNER_NODE.id, hostId: OWNER_NODE.hostId },
        ]);
      },
    );

    it("keeps a readable copy beside its loaded live tab when another chat tab makes the canvas look again", async () => {
      const loaded = poolWindowSnapshot(
        "u-1",
        "Sent before the refusal",
        OWNER_NODE.hostId,
      );
      const node = await openLoadedLiveChat(loaded);
      expect(await screen.findByText("Sent before the refusal")).not.toBeNull();
      await closeWithRefusal();
      const copy = publishedCanvasChat(LEGACY_TEAM_SANDBOX_HOST_ID);
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(TAB_ID, copy);
      });
      await advanceLegendListTime(0);
      expect(await screen.findByText("here is the change")).not.toBeNull();
      expect(tabs()).toMatchObject([node, copy]);
      // A chat tab that names its owner: the canvas counts them again.
      const another: EpicCanvasTileRef = {
        id: "chat-another",
        instanceId: "another-live",
        type: "chat",
        name: "Another chat",
        hostId: OWNER_NODE.hostId,
        ownerUserId: "u-1",
      };

      act(() => {
        useEpicCanvasStore.getState().openTileInTab(TAB_ID, another);
      });
      await advanceLegendListTime(0);

      expect(tabs()).toMatchObject([node, copy, another]);
    });

    it("keeps a live tab that shows the published copy itself", async () => {
      createCanvasAuthority("ready");
      registerTask(LEGACY_TEAM_SANDBOX_HOST_ID);
      listPublishedChat();
      await clearChatPartCache(undefined);
      const node = { ...OWNER_NODE, instanceId: "live-showing-the-copy" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      await waitForCanvasHandle(node, "owner");
      await closeWithRefusal();
      expect(await screen.findByText("here is the change")).not.toBeNull();

      await pressRow();

      expect(tabs()).toMatchObject([node]);
      expect(screen.getByText("here is the change")).not.toBeNull();
    });
  });
});
