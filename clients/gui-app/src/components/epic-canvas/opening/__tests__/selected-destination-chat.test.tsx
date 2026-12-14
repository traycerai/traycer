import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { use, type ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import {
  acquireRemoteSession,
  readyRemoteSessionServes,
  retireAllRemoteSessions,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { keylessSessionPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  openViewRequestSchema,
  type OpenViewPage,
  type OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  TaskAdmission,
  TaskPresentationContext,
} from "@/lib/registries/task-presentation";
import {
  evictChatTabStateForChat,
  peekSavedChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import { ChatOpeningEvictedSendContext } from "@/components/chat/chat-tile-session-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { saveOpeningChatPosition } from "@/components/chat/chat-scroll-restoration";
import { SelectedDestination } from "../selected-destination";

const EPIC_ID = "selected-chat-peer-epic";
const TASK_HOST_ID = "selected-chat-task-host";
const OWNER_HOST_ID = "selected-chat-owner-host";
const USER_ID = "selected-chat-user";
const CHAT_ID = "selected-chat-id";
const INSTANCE_ID = "selected-chat-instance";

const fixture = vi.hoisted(() => ({
  servingHostId: "pool",
  servingSettled: false,
  ownerReachability: "unreachable" as "reachable" | "unreachable",
  userId: "",
  targets: new Map<string, HostDirectoryEntry>(),
  clients: new Map<string, FakeStreamClient>(),
  setAside: vi.fn<
    typeof import("@/lib/bots-in-tasks/use-chat-powers").usePublishedChatSetAside
  >(() => false),
  refusesStore: vi.fn<
    typeof import("@/hooks/chats/use-host-refuses-epic-store").useHostRefusesEpicStore
  >(() => false),
  liveConversion: vi.fn(),
  sendOwners: [] as object[],
  exposedSendOwners: [] as (object | null)[],
  stampedTabHosts: [] as string[],
}));

vi.mock("@/lib/chats/chat-serving-witness", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-serving-witness")
  >()),
  useChatServingHostId: () => fixture.servingHostId,
  useChatServingSettled: () => fixture.servingSettled,
  useChatEvictionServing: () => ({ served: true, held: true }),
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: fixture.ownerReachability }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (fixture.targets.get(hostId) ?? null),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: () => ({ data: [] }),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => ({
    revalidateForReconnect: () => Promise.resolve("rejected" as const),
  }),
}));
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-stream-client-for")
    >();
  const { remoteAwareOwnerIdentityKey } =
    await import("@/lib/host/transport-key");
  return {
    ...actual,
    useHostStreamClientBindingFor: (target: HostDirectoryEntry | null) => {
      if (target === null) return null;
      const client = fixture.clients.get(target.hostId);
      const transportKey = remoteAwareOwnerIdentityKey(target, fixture.userId);
      if (client === undefined || transportKey === null) return null;
      return {
        client,
        transportKey,
        pin: () => undefined,
        unpin: () => undefined,
      };
    },
  };
});
vi.mock("@/lib/chats/chat-open-expectations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-open-expectations")
  >()),
  useAdmittedChatOpenMember: () => null,
}));
vi.mock("@/lib/bots-in-tasks/use-chat-powers", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/use-chat-powers")
  >()),
  usePublishedChatSetAside: fixture.setAside,
}));
vi.mock(
  "@/hooks/chats/use-host-refuses-epic-store",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-host-refuses-epic-store")
    >()),
    useHostRefusesEpicStore: fixture.refusesStore,
  }),
);
vi.mock(
  "@/hooks/chats/use-published-chat-live-conversion",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-published-chat-live-conversion")
    >()),
    usePublishedChatLiveConversion: (input: unknown): void => {
      fixture.liveConversion(input);
    },
  }),
);
vi.mock("@/hooks/chats/use-evicted-chat-send", async () => {
  const { useState } = await import("react");
  return {
    useEvictedChatSend: () => {
      const [send] = useState(() => ({
        parks: true,
        served: true,
        parked: [],
        ready: false,
        park: () => false,
        take: () => [],
        settle: () => undefined,
        refuse: () => undefined,
      }));
      fixture.sendOwners.push(send);
      return send;
    },
  };
});
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: (
    selector: (state: { chatRetractions: Record<string, null> }) => unknown,
  ) => selector({ chatRetractions: {} }),
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-scope", () => ({
  TileFindScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/epic-canvas/tile-minimap/tile-minimap-scope", () => ({
  TileMinimapScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/links/link-target-provider", () => ({
  LinkTargetProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/composer/restored-chat-composer", () => ({
  RestoredChatComposerOwner: ({ children }: { children: ReactNode }) => (
    <>
      {children}
      <EvictedContextProbe />
    </>
  ),
}));

function EvictedContextProbe() {
  const send = use(ChatOpeningEvictedSendContext);
  fixture.stampedTabHosts.push(useTabHostId());
  fixture.exposedSendOwners.push(send);
  return (
    <output data-testid="evicted-send-context">
      {send?.parks === true ? "present" : "lost"}
    </output>
  );
}

class ReadyPoolSession
  extends FakeStreamSession
  implements IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry>
{
  private methodSupport: StreamMethodSupport = "unknown";
  private schemaVersion: SchemaVersion | null = null;

  start = vi.fn();
  isClosed = () => false;
  isReady = () => true;
  noiseSuite = () => null;
  isSilentFor = () => false;
  sendUnary = vi.fn(() => Promise.resolve({}) as never);
  subscribe = vi.fn(() => this.notUsed());
  subscribeAtVersion = vi.fn(() => this.notUsed());
  subscribeWithParamsProvider = vi.fn(() => this.notUsed());
  subscribeWithParamsProviderAtVersion = vi.fn(() => this.notUsed());
  notifyBearerRotated = vi.fn();
  notifyCloudVerdictChanged = vi.fn();
  wake = vi.fn();
  forceReconnect = vi.fn();
  redialIfWaiting = vi.fn();
  onClosed = () => () => undefined;
  subscribeAvailabilityRecovered = () => () => undefined;
  subscribeReadinessLost = () => () => undefined;
  isHostAttached = () => true;
  subscribeHostAttached = () => () => undefined;
  getMethodSupport = () => this.methodSupport;
  getMethodSchemaVersion = () => this.schemaVersion;
  subscribeMethodSupport = () => () => undefined;
  terminalFatal = () => null;
  close = () => undefined;

  setPoolMethodsSupported(): void {
    this.methodSupport = "supported";
    this.schemaVersion = { major: 1, minor: 0 };
  }

  private notUsed(): never {
    throw new Error("the readiness fixture is not a stream transport");
  }
}

function taskFrame(kind: "reserved" | "granted"): OpenViewServerFrame {
  const binding = { attemptId: "task-attempt", viewId: "task-view" };
  return kind === "reserved"
    ? {
        kind,
        hasBinaryPayload: false,
        binding,
        subscriberId: "task-subscriber",
        readId: null,
        preview: null,
      }
    : {
        kind,
        hasBinaryPayload: false,
        binding,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "cloud" },
        environmentId: null,
      };
}

function resourceFrame(
  kind: "reserved" | "granted",
  binding: { attemptId: string; viewId: string },
): OpenViewServerFrame {
  return kind === "reserved"
    ? {
        kind,
        hasBinaryPayload: false,
        binding,
        subscriberId: "chat-subscriber",
        readId: null,
        preview: 1,
      }
    : {
        kind,
        hasBinaryPayload: false,
        binding,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "cloud" },
        environmentId: null,
      };
}

function chatOffer(
  binding: { attemptId: string; viewId: string },
  generation: string,
): OpenViewServerFrame {
  const page: OpenViewPage = {
    cut: {
      revision: "chat-index-revision-1",
      anchor: JSON.stringify({
        kind: "occurrence",
        generation,
        orderKey: "order-2",
        rowId: "message-row-2",
      }),
      anchorOrdinal: 1,
      window: 0,
      empty: false,
    },
    content: {
      kind: "chat",
      generation,
      atStart: false,
      atEnd: true,
      rows: [
        {
          orderKey: "order-1",
          rowId: "message-row-1",
          locator: { kind: "block", id: "saved-block-duplicate" },
          text: "Earlier message block",
          truncated: false,
        },
        {
          orderKey: "order-2",
          rowId: "message-row-2",
          locator: { kind: "block", id: "saved-block-duplicate" },
          text: "Latest message block",
          truncated: false,
        },
      ],
    },
    before: "older-window",
    after: null,
  };
  return {
    kind: "offer",
    hasBinaryPayload: false,
    binding,
    offerId: "chat-preview-offer",
    page,
  };
}

let activeTask: TaskAdmission | null = null;
let poolLease: IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry> | null =
  null;

afterEach(() => {
  cleanup();
  activeTask?.close("test complete");
  activeTask = null;
  poolLease?.close();
  poolLease = null;
  retireAllRemoteSessions();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  fixture.servingHostId = POOL_HOST_ID;
  fixture.servingSettled = false;
  fixture.ownerReachability = "unreachable";
  fixture.userId = "";
  fixture.targets.clear();
  fixture.clients.clear();
  evictChatTabStateForChat({ epicId: EPIC_ID, chatId: CHAT_ID });
  fixture.setAside.mockClear();
  fixture.refusesStore.mockClear();
  fixture.liveConversion.mockClear();
  fixture.sendOwners.length = 0;
  fixture.exposedSendOwners.length = 0;
  fixture.stampedTabHosts.length = 0;
  vi.useRealTimers();
});

function savePoolOccurrence(generation: string): void {
  const row = {
    orderKey: "order-2",
    rowId: "message-row-2",
    locator: { kind: "block", id: "saved-block-duplicate" },
    text: "Latest message block",
    truncated: false,
  } satisfies Extract<
    OpenViewPage["content"],
    { kind: "chat" }
  >["rows"][number];
  saveOpeningChatPosition(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: OWNER_HOST_ID,
      tileInstanceId: INSTANCE_ID,
    },
    row,
    {
      follow: false,
      offset: -23,
      hostId: null,
      generation,
    },
  );
}

function mountPoolSelectedChat() {
  fixture.userId = USER_ID;
  fixture.servingHostId = POOL_HOST_ID;
  fixture.servingSettled = false;
  const poolSession = new ReadyPoolSession();
  poolSession.setPoolMethodsSupported();
  const poolIdentity: RemoteSessionIdentity = {
    ...keylessSessionPq,
    hostId: POOL_HOST_ID,
    userId: USER_ID,
    hostPublicKey: "pool-key",
    relayAttachUrl: "wss://pool.test/rpc",
    authRecovery: "revalidate",
    authEpoch: "chat-test-auth-epoch",
    openAuth: "pool-bearer",
    localGeneration: "",
  };
  poolLease = acquireRemoteSession(
    poolIdentity,
    { proactiveWakeEligible: true },
    () => poolSession,
  );
  expect(
    readyRemoteSessionServes(POOL_HOST_ID, USER_ID, [
      "epic.openView",
      "chat.boundAtRest",
    ]),
  ).toBe(true);

  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: USER_ID,
      userName: "Chat reader",
      email: "reader@example.test",
    },
    contextMetadata: { userId: USER_ID, username: "chat-reader" },
  });
  const ownerTarget: HostDirectoryEntry = {
    ...mockLocalHostEntry,
    hostId: OWNER_HOST_ID,
  };
  const poolTarget = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (poolTarget === null) throw new Error("expected pool target fixture");
  fixture.targets.set(POOL_HOST_ID, poolTarget);
  fixture.targets.set(OWNER_HOST_ID, ownerTarget);
  const taskClient = new FakeStreamClient(true);
  const poolClient = new FakeStreamClient(true);
  const ownerClient = new FakeStreamClient(true);
  fixture.clients.set(POOL_HOST_ID, poolClient);
  fixture.clients.set(OWNER_HOST_ID, ownerClient);
  const task = new TaskAdmission({
    epicId: EPIC_ID,
    hostId: TASK_HOST_ID,
    userId: USER_ID,
    transport: null,
    retained: taskClient,
    changed: () => undefined,
  });
  activeTask = task;
  const taskSession = taskClient.sessions[0];
  taskSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
  taskSession.emit(taskFrame("reserved"), null);
  taskSession.emit(taskFrame("granted"), null);

  const node = {
    ...makeOpenableNodeRef({
      id: CHAT_ID,
      instanceId: INSTANCE_ID,
      type: "chat",
      name: "Named conversation",
      hostId: OWNER_HOST_ID,
    }),
    ownerUserId: USER_ID,
  };
  const selection = {
    epicId: EPIC_ID,
    viewTabId: "chat-reader-tab",
    tileId: "chat-reader-pane",
    node,
    isActive: true,
    taskStatus: "granted" as const,
    taskReady: false,
    taskRetry: vi.fn(),
    taskStart: performance.now(),
    journey: 1,
  };
  const view = render(
    <TaskPresentationContext value={task.presentation}>
      <SelectedDestination {...selection} />
    </TaskPresentationContext>,
  );
  return { poolSession, poolClient, ownerClient, task, selection, view };
}

describe("SelectedDestination chat source changes", () => {
  it("carries a deliberately saved block from the warm pool preview to the owner under a fresh control generation", () => {
    vi.useFakeTimers();
    savePoolOccurrence("chat-index-generation-1");
    const { poolClient, ownerClient, task, selection, view } =
      mountPoolSelectedChat();

    expect(poolClient.sessions).toHaveLength(1);
    const poolParams = poolClient.subscribesAtVersion[0]?.params;
    expect(poolParams).toMatchObject({
      hostId: null,
      resource: {
        kind: "chat",
        ownerUserId: USER_ID,
        chatId: CHAT_ID,
        ownerHostId: OWNER_HOST_ID,
        target: {
          kind: "occurrence",
          generation: "chat-index-generation-1",
          orderKey: "order-2",
          rowId: "message-row-2",
        },
      },
      preview: 1,
    });
    const poolRequest = openViewRequestSchema.parse(poolParams);
    const poolPane = poolClient.sessions.at(0);
    if (!poolPane) throw new Error("pool opening did not subscribe");
    poolPane.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const poolBinding = {
      attemptId: "pool-chat-attempt",
      viewId: "pool-chat-view",
    };
    act(() => {
      poolPane.emit(resourceFrame("reserved", poolBinding), null);
      poolPane.emit(resourceFrame("granted", poolBinding), null);
      poolPane.emit(chatOffer(poolBinding, "chat-index-generation-1"), null);
    });
    expect(screen.getByText("Latest message block")).toBeTruthy();
    expect(screen.getByTestId("evicted-send-context").textContent).toBe(
      "present",
    );
    const firstSendOwner = fixture.sendOwners.at(-1);
    const firstExposedSendOwner = fixture.exposedSendOwners.at(-1);
    if (firstSendOwner === undefined || firstExposedSendOwner === undefined)
      throw new Error(
        "the parked-send context was not exposed after the pool grant",
      );

    const scroller = screen.getByRole("region", { name: "Messages" });
    const rect = (top: number, bottom: number) =>
      ({
        x: 0,
        y: top,
        top,
        bottom,
        left: 0,
        right: 300,
        width: 300,
        height: bottom - top,
        toJSON: () => ({}),
      }) as DOMRect;
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(scroller, "getBoundingClientRect", {
      configurable: true,
      value: () => rect(100, 200),
    });
    const rows = Array.from(scroller.children);
    Object.defineProperty(rows[0], "getBoundingClientRect", {
      configurable: true,
      value: () => rect(90, 99),
    });
    Object.defineProperty(rows[1], "getBoundingClientRect", {
      configurable: true,
      value: () => rect(170, 210),
    });
    act(() => {
      Object.assign(scroller, { scrollTop: 120 });
      fireEvent.scroll(scroller);
    });
    expect(
      peekSavedChatTabState({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: OWNER_HOST_ID,
        tileInstanceId: INSTANCE_ID,
      }),
    ).toMatchObject({
      mode: "free-scrolling",
      openingLocator: { kind: "block", blockId: "saved-block-duplicate" },
      openingOccurrence: {
        hostId: null,
        target: {
          kind: "occurrence",
          generation: "chat-index-generation-1",
          orderKey: "order-2",
          rowId: "message-row-2",
        },
      },
    });
    expect(fixture.stampedTabHosts.at(-1)).toBe(OWNER_HOST_ID);

    fixture.servingHostId = OWNER_HOST_ID;
    fixture.servingSettled = true;
    fixture.ownerReachability = "reachable";
    view.rerender(
      <TaskPresentationContext value={task.presentation}>
        <SelectedDestination {...selection} />
      </TaskPresentationContext>,
    );

    expect(ownerClient.sessions).toHaveLength(1);
    const ownerParams = ownerClient.subscribesAtVersion[0]?.params;
    const ownerRequest = openViewRequestSchema.parse(ownerParams);
    expect(ownerParams).toMatchObject({
      hostId: OWNER_HOST_ID,
      resource: {
        kind: "chat",
        ownerUserId: USER_ID,
        chatId: CHAT_ID,
        target: { kind: "block", blockId: "saved-block-duplicate" },
      },
      preview: 1,
    });
    expect(ownerParams).not.toHaveProperty("resource.ownerHostId");
    expect(
      poolClient.subscribesAtVersion.filter(
        (subscription) => subscription.method === "epic.openView",
      ),
    ).toHaveLength(1);
    expect(poolPane.closed).toBe(true);
    const ownerPane = ownerClient.sessions.at(0);
    if (!ownerPane) throw new Error("owner opening did not subscribe");
    ownerPane.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const ownerBinding = {
      attemptId: "owner-chat-attempt",
      viewId: "owner-chat-view",
    };
    act(() => {
      ownerPane.emit(resourceFrame("reserved", ownerBinding), null);
      ownerPane.emit(resourceFrame("granted", ownerBinding), null);
    });
    expect(screen.getByTestId("evicted-send-context").textContent).toBe(
      "present",
    );
    expect(fixture.sendOwners.at(-1)).toBe(firstSendOwner);
    expect(fixture.exposedSendOwners.at(-1)).toBe(firstExposedSendOwner);
    expect(ownerRequest.generation).not.toBe(poolRequest.generation);
    expect(task.presentation.ready).toBe(false);
  });

  it("withholds a saved occurrence when the offered row has a different generation", () => {
    vi.useFakeTimers();
    savePoolOccurrence("requested-generation");
    const { poolClient } = mountPoolSelectedChat();
    const params = poolClient.subscribesAtVersion[0]?.params;
    expect(openViewRequestSchema.parse(params).resource).toMatchObject({
      kind: "chat",
      target: {
        kind: "occurrence",
        generation: "requested-generation",
        orderKey: "order-2",
        rowId: "message-row-2",
      },
    });

    const pane = poolClient.sessions[0];
    pane.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const binding = { attemptId: "stale-occurrence", viewId: "stale-view" };
    act(() => {
      pane.emit(resourceFrame("reserved", binding), null);
      pane.emit(resourceFrame("granted", binding), null);
      pane.emit(chatOffer(binding, "different-generation"), null);
    });
    expect(screen.queryByText("Latest message block")).toBeNull();
    expect(screen.queryByText("Earlier message block")).toBeNull();
    expect(screen.queryByRole("region", { name: "Messages" })).toBeNull();
  });

  it("opens a pool-hosted published copy as an exact-owner chat read", () => {
    vi.useFakeTimers();
    fixture.userId = USER_ID;
    const poolSession = new ReadyPoolSession();
    poolSession.setPoolMethodsSupported();
    const poolIdentity: RemoteSessionIdentity = {
      ...keylessSessionPq,
      hostId: POOL_HOST_ID,
      userId: USER_ID,
      hostPublicKey: "pool-key-published",
      relayAttachUrl: "wss://pool-published.test/rpc",
      authRecovery: "revalidate",
      authEpoch: "published-chat-auth-epoch",
      openAuth: "pool-bearer",
      localGeneration: "",
    };
    poolLease = acquireRemoteSession(
      poolIdentity,
      { proactiveWakeEligible: true },
      () => poolSession,
    );
    expect(
      readyRemoteSessionServes(POOL_HOST_ID, USER_ID, [
        "epic.openView",
        "chat.boundAtRest",
      ]),
    ).toBe(true);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: USER_ID,
        userName: "Chat reader",
        email: "reader@example.test",
      },
      contextMetadata: { userId: USER_ID, username: "chat-reader" },
    });

    const taskClient = new FakeStreamClient(true);
    const task = new TaskAdmission({
      epicId: EPIC_ID,
      hostId: POOL_HOST_ID,
      userId: USER_ID,
      transport: null,
      retained: taskClient,
      changed: () => undefined,
    });
    activeTask = task;
    const taskSession = taskClient.sessions[0];
    taskSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
    taskSession.emit(taskFrame("reserved"), null);
    taskSession.emit(taskFrame("granted"), null);
    const node = makePublishedChatTileRef({
      taskId: EPIC_ID,
      chatId: CHAT_ID,
      ownerUserId: USER_ID,
      ownerHostId: OWNER_HOST_ID,
      name: "Published conversation",
      hostId: POOL_HOST_ID,
    });
    const selection = {
      epicId: EPIC_ID,
      viewTabId: "published-chat-tab",
      tileId: "published-chat-pane",
      node,
      isActive: true,
      taskStatus: "granted" as const,
      taskReady: false,
      taskRetry: vi.fn(),
      taskStart: performance.now(),
      journey: 1,
    };
    render(
      <TaskPresentationContext value={task.presentation}>
        <SelectedDestination {...selection} />
      </TaskPresentationContext>,
    );

    expect(fixture.setAside).toHaveBeenCalledWith(node);
    expect(fixture.refusesStore).toHaveBeenCalledWith(OWNER_HOST_ID, EPIC_ID);
    expect(fixture.liveConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        node,
        ownerRefusesStore: false,
        ownerIsThisHost: false,
      }),
    );
    const openRequests = taskClient.subscribesAtVersion
      .filter((item) => item.method === "epic.openView")
      .map((item) => openViewRequestSchema.parse(item.params));
    expect(openRequests).toContainEqual(
      expect.objectContaining({
        hostId: null,
        home: { kind: "cloud" },
        resource: {
          kind: "chat",
          chatId: CHAT_ID,
          ownerUserId: USER_ID,
          ownerHostId: OWNER_HOST_ID,
          publicId: null,
          target: { kind: "tail" },
        },
      }),
    );
    expect(
      openRequests.some((request) => request.resource.kind === "published"),
    ).toBe(false);
    expect(taskClient.sessions).toHaveLength(2);
  });
});
