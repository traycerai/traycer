import { acceptingEpicNavigate } from "@/__tests__/accept-epic-navigation";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  MockHandlerMap,
  MockMethodHandler,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type {
  HostRequestOptions,
  RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys } from "@/lib/query-keys";
import * as clients from "@/lib/host/binding-host-client";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ChatSearchMessageMatch,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { TeammateTaskBot } from "../teammate-task-chats";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const navigateSpy = vi.hoisted(() => vi.fn<typeof acceptingEpicNavigate>());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateSpy,
}));

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

const searchTiming = vi.hoisted(() => {
  const createHold = () => {
    let heldQuery: string | null = null;
    let version = 0;
    const listeners = new Set<() => void>();
    return {
      get heldQuery() {
        return heldQuery;
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getVersion: () => version,
      setHeldQuery: (query: string | null) => {
        heldQuery = query;
        version += 1;
        listeners.forEach((listener) => listener());
      },
    };
  };
  return { deferredSearch: createHold(), debouncedSearch: createHold() };
});
export const deferredSearch = searchTiming.deferredSearch;
export const debouncedSearch = searchTiming.debouncedSearch;

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useDeferredValue: (value: string) => {
      const deferred = react.useDeferredValue(value);
      react.useSyncExternalStore(
        searchTiming.deferredSearch.subscribe,
        searchTiming.deferredSearch.getVersion,
        searchTiming.deferredSearch.getVersion,
      );
      return searchTiming.deferredSearch.heldQuery ?? deferred;
    },
  };
});

vi.mock("@/hooks/ui/use-debounced-value", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/ui/use-debounced-value")>();
  const react = await vi.importActual<typeof import("react")>("react");
  return {
    ...original,
    useDebouncedValue: (value: string, delayMs: number) => {
      original.useDebouncedValue(value, delayMs);
      react.useSyncExternalStore(
        searchTiming.debouncedSearch.subscribe,
        searchTiming.debouncedSearch.getVersion,
        searchTiming.debouncedSearch.getVersion,
      );
      return searchTiming.debouncedSearch.heldQuery ?? value;
    },
  };
});

export const EPIC_ID = "task-search-component";
export const HOST_ID = mockLocalHostEntry.hostId;
export const OWNER_ID = "task-search-owner";
export const BOT_ID = "task-search-bot";
export const THREAD_ID = "task-search-thread";
export const AGENT_ID = "task-search-agent";
export const STRAY_ID = "task-search-stray";

export const OTHER_HOST_ID = "other-host";
const defaultRemote = {
  ...mockRemoteHostEntry,
  hostId: OTHER_HOST_ID,
  remoteStatus: { connectivity: "online" },
  sandbox: null,
  publicKey: "fixture",
  owner: { kind: "user" as const, id: OWNER_ID },
};
let remote: Omit<typeof defaultRemote, "owner"> & {
  owner:
    | typeof defaultRemote.owner
    | { kind: "team"; id: string; name: string }
    | null;
} = defaultRemote;
let localHost = mockLocalHostEntry;
let directoryChanged: () => void;
export function changeLocalOwner(
  owner: NonNullable<typeof mockLocalHostEntry.owner>,
) {
  localHost = { ...mockLocalHostEntry, owner };
  directoryChanged();
}
export function changeRemoteOwner(owner: typeof remote.owner) {
  remote = { ...defaultRemote, owner };
  directoryChanged();
}
export const remoteHandshake = vi.fn<(signal: AbortSignal) => Promise<void>>();
class RemoteMessenger extends MockHostMessenger<HostRpcRegistry> {
  override async request<M extends keyof HostRpcRegistry & string>(
    method: M,
    params: RequestOfMethod<HostRpcRegistry, M>,
    options: HostRequestOptions,
  ) {
    const { abortSignal } = options.authority;
    await remoteHandshake(abortSignal);
    abortSignal.throwIfAborted();
    return super.request(method, params, options);
  }
}

export const secondSearch =
  vi.fn<MockMethodHandler<HostRpcRegistry, "chat.search">>();
export let queryClient: QueryClient;
export let client: HostClient<HostRpcRegistry>;
export let remoteClient: HostClient<HostRpcRegistry>;
export let tabId = "";

export let panel: {
  searchHandler: MockMethodHandler<HostRpcRegistry, "chat.search">;
  teammates: ReadonlyArray<TeammateTaskBot>;
  inDrawer: boolean;
  tooltipsSuppressed: boolean;
  sessionHostId: string;
  sessionClient: HostClient<HostRpcRegistry>;
};

/** What each `chat.search` request asked, in arrival order. */
export let requests: Array<{
  readonly query: string;
  readonly tiers: ReadonlyArray<string> | null;
  readonly roleFilter: string;
  readonly cursor: string | null;
}> = [];

export function messageMatch(
  chatId: string,
  tier: "user" | "assistant" | "reply",
  text: string,
): ChatSearchMessageMatch {
  return {
    epicId: EPIC_ID,
    ownerUserId: OWNER_ID,
    chatId,
    title: chatId === STRAY_ID ? "Stray chat" : "Needle helper",
    lifecycleState: "active",
    updatedAt: 1,
    mark: null,
    matchCount: 1,
    best: {
      messageId: `${chatId}-message`,
      tier,
      createdAt: 1,
      interAgent: false,
      writer: tier === "user" ? { kind: "self" } : undefined,
      truncated: false,
      snippet: { text, highlights: [] },
    },
    messages: [],
  };
}

function warmTask(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Needle helper",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
    chatProjection(THREAD_ID, {
      title: "Zeta review",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
    }),
    chatProjection(AGENT_ID, {
      title: "Omega runner",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "agent",
      parentId: BOT_ID,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

export function searchInput(): HTMLInputElement {
  const input = screen.getByTestId("task-panel-bots-search-input");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("the search field is not an input");
  }
  return input;
}

export function answer(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): ChatSearchResponse {
  return {
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: [...messages],
    messageNextCursor: null,
    indexState: "complete",
  };
}

/** Puts `text` in the box as one edit, so the host sees only that query. */
export async function enterQuery(user: UserEvent, text: string): Promise<void> {
  await user.click(searchInput());
  await user.paste(text);
}

export function setMessageMatches(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  panel.searchHandler = () => answer(messages);
}

export async function answeredQuery(query: string): Promise<void> {
  await waitFor(() => {
    expect(requests.some((request) => request.query === query)).toBe(true);
    expect(queryClient.isFetching()).toBe(0);
  });
}

export function resultNamed(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

export function sidePaneChatIds(): string[] {
  const canvasStore = useEpicCanvasStore.getState();
  const canvas = canvasStore.canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  const pane = findPaneByRole(canvas.root, "threads");
  if (pane === null) return [];
  return pane.tabInstanceIds.flatMap((instanceId) => {
    const tile = canvas.tilesByInstanceId[instanceId];
    return tile === undefined ? [] : [tile.id];
  });
}

beforeEach(async () => {
  __resetTabNavigationControllerForTesting();
  __resetTabSyncCoordinatorForTesting();
  const ready = Promise.resolve();
  installTabSyncCoordinator({ readyPromise: ready });
  await ready;
  taskPanelLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
  });
  queryClient.setQueryData(
    authQueryKeys.hostOwnership(null, OWNER_ID, HOST_ID),
    { hostId: HOST_ID, owner: { kind: "user", id: OWNER_ID } },
  );
  localHost = mockLocalHostEntry;
  remote = defaultRemote;
  installHostConnectionRegistrySource({
    directory: {
      findById: (id) => {
        if (id === HOST_ID) return localHost;
        return id === OTHER_HOST_ID ? remote : null;
      },
      onDirectoryChanged: (listener) => {
        directoryChanged = listener;
        return { dispose: () => undefined };
      },
    },
    leases: null,
  });
  warmTask();
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "chat.search": (params) => {
      requests.push({
        query: params.query,
        tiers: params.tiers,
        roleFilter: params.roleFilter,
        cursor: params.messageCursor,
      });
      return panel.searchHandler(params);
    },
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "task-bots-search",
    handlers,
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? localHost : null),
    messenger,
  });
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
  });
  const viewer = createRequestContextFixture({
    origin: "renderer",
    identity: { ...context.identity, userId: OWNER_ID },
  });
  spine.setRequestContext(viewer);
  remoteHandshake.mockReset().mockResolvedValue(undefined);
  secondSearch.mockReset().mockReturnValue(answer([]));
  const second = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === OTHER_HOST_ID ? remote : null),
    messenger: new RemoteMessenger({
      registry: hostRpcRegistry,
      requestId: () => "remote",
      handlers: { "chat.search": secondSearch },
    }),
  });
  second.setRequestContext(viewer);
  const named = second.createRequesterForHostId(OTHER_HOST_ID);
  remoteClient = named;
  vi.spyOn(clients, "resolveNamedHostClient").mockImplementation(
    (_binding, id) => (id === OTHER_HOST_ID ? named : null),
  );
  recordNegotiatedHostManifest(OTHER_HOST_ID, {
    "chat.search": { major: 1, minor: 3 },
  });
  client = spine.createRequester(mockLocalHostEntry);
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 1 },
  });
  requests = [];
  panel = {
    searchHandler: () => answer([]),
    teammates: [],
    inDrawer: false,
    tooltipsSuppressed: false,
    sessionHostId: HOST_ID,
    sessionClient: client,
  };
  navigateSpy.mockReset();
  navigateSpy.mockImplementation(acceptingEpicNavigate);
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
});

afterEach(() => {
  act(() => deferredSearch.setHeldQuery(null));
  act(() => debouncedSearch.setHeldQuery(null));
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useChatSearchStore.getState().resetForTests();
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  resetNegotiatedManifests();
  resetHostConnectionRegistryForTest();
  vi.mocked(clients.resolveNamedHostClient).mockRestore();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});
