import { QueryClient } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { afterEach, beforeEach, vi } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  MockHandlerMap,
  MockMethodHandler,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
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
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { TeammateTaskBot } from "../teammate-task-chats";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const navigateSpy = vi.hoisted(() => vi.fn<(...args: unknown[]) => void>());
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

export let queryClient: QueryClient;
export let client: HostClient<HostRpcRegistry>;
export let tabId = "";

export let panel: {
  searchHandler: MockMethodHandler<HostRpcRegistry, "chat.search">;
  teammates: ReadonlyArray<TeammateTaskBot>;
  inDrawer: boolean;
  tooltipsSuppressed: boolean;
  sessionHostId: string;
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

beforeEach(() => {
  taskPanelLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
  });
  requests = [];
  panel = {
    searchHandler: () => answer([]),
    teammates: [],
    inDrawer: false,
    tooltipsSuppressed: false,
    sessionHostId: HOST_ID,
  };
  navigateSpy.mockReset();
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useChatSearchStore.getState().resetForTests();
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  resetNegotiatedManifests();
});
