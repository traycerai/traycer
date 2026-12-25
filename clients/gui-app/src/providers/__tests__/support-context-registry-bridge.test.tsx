import { act, cleanup, render } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { routeTree } from "@/routeTree.gen";
import type { AppRouter } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  __resetSupportContextRegistryForTests,
  getSupportContextSnapshot,
} from "@/lib/support-context-registry";
import { SupportContextRegistryBridge } from "../support-context-registry-bridge";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { rateLimitProviderState } from "@/hooks/rate-limits/__tests__/profile-usage-fixtures";
import { providersListQueryKey } from "@/lib/query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { PRESTART_SETTINGS } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";

/**
 * The bridge sits above every tab, so its `hostId` is the app-wide effective
 * host. A report from a chat tab bound to another host used to name the
 * default host and nothing else, which made "which machine was this chat on"
 * unanswerable from the report. `tabHostId` is the tab's own binding.
 */

const mocks = vi.hoisted(() => ({
  addressableHostId: "host-app-default" as string | null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => mocks.addressableHostId,
}));

// A real router, never loaded: the bridge only reads `state`/`subscribe`, and
// the route template is not what these tests are about.
const ROUTER: AppRouter = createRouter({
  routeTree,
  history: createMemoryHistory({ initialEntries: ["/"] }),
  context: {
    queryClient: new QueryClient(),
    getAuthSnapshot: () => useAuthStore.getState(),
    getHostClient: () => null,
  },
});

function recordRef(
  type: "chat" | "spec" | "ticket",
  hostId: string,
): EpicCanvasTileRef {
  return {
    id: `${type}-1`,
    instanceId: `instance-${type}`,
    type,
    name: type,
    hostId,
  };
}

function terminalRef(hostId: string): EpicCanvasTileRef {
  return {
    id: "terminal-1",
    instanceId: "instance-terminal",
    type: "terminal",
    name: "Terminal",
    titleSource: "manual",
    hostId,
    cwd: "/work",
  };
}

function browserRef(hostId: string): EpicCanvasTileRef {
  return {
    id: "browser-1",
    instanceId: "instance-browser",
    type: "browser-session",
    name: "Browser",
    hostId,
    viewportPreset: "responsive",
    sessionId: "session-1",
    tabId: "browser-tab-1",
  };
}

function blankRef(hostId: string): EpicCanvasTileRef {
  return {
    id: "blank-1",
    instanceId: "instance-blank",
    type: "blank",
    name: "New tab",
    hostId,
  };
}

/** Opens `ref` as the active tile of a real epic tab in the real canvas store. */
function openActiveTile(ref: EpicCanvasTileRef): void {
  const store = useEpicCanvasStore.getState();
  const viewTabId = store.openEpicTab("epic-1", "Epic");
  store.openTileInTab(viewTabId, ref);
}

let queryClient = new QueryClient();

/** Every commit the bridge drew, by the profiler's phase. */
function renderBridge(): string[] {
  const commits: string[] = [];
  render(
    <QueryClientProvider client={queryClient}>
      <Profiler
        id="bridge"
        onRender={(_id, phase) => {
          commits.push(phase);
        }}
      >
        <SupportContextRegistryBridge router={ROUTER} />
      </Profiler>
    </QueryClientProvider>,
  );
  return commits;
}

/** Opens a task holding one chat on `model`, and returns the task's tab. */
function openTaskWithChat(epicId: string, model: string): string {
  const chatId = `chat-of-${epicId}`;
  warmEpic(epicId, [
    chatProjection(chatId, { settings: { ...PRESTART_SETTINGS, model } }),
  ]);
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(epicId, epicId);
  store.openTileInTab(tabId, {
    id: chatId,
    instanceId: `instance-of-${epicId}`,
    type: "chat",
    name: "Chat",
    hostId: `host-of-${epicId}`,
  });
  return tabId;
}

function changeModel(epicId: string, model: string): void {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not open`);
  const chat = chatProjection(`chat-of-${epicId}`, {
    settings: { ...PRESTART_SETTINGS, model },
  });
  act(() => {
    handle.store.setState({
      chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
    });
  });
}

beforeEach(() => {
  queryClient = new QueryClient();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  coolAllEpics();
  __resetSupportContextRegistryForTests();
  mocks.addressableHostId = "host-app-default";
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("SupportContextRegistryBridge tab host", () => {
  it("records the chat tab's own host beside the app-wide host", () => {
    openActiveTile(recordRef("chat", "host-tab-bound"));

    renderBridge();

    const snapshot = getSupportContextSnapshot();
    expect(snapshot.hostId).toEqual({
      status: "known",
      value: "host-app-default",
    });
    expect(snapshot.tabHostId).toEqual({
      status: "known",
      value: "host-tab-bound",
    });
  });

  it.each(["spec", "ticket"] as const)(
    "records a %s tile's bound host the same way",
    (type) => {
      openActiveTile(recordRef(type, "host-bound"));

      renderBridge();

      expect(getSupportContextSnapshot().tabHostId).toEqual({
        status: "known",
        value: "host-bound",
      });
    },
  );

  // Renderer-only tiles are not record-backed, so the record-backed selector
  // never returns them; the bridge has to read the active tile itself.
  it.each([
    ["terminal", terminalRef("host-term")],
    ["browser", browserRef("host-browser")],
  ] as const)("records a %s tile's bound host", (_kind, ref) => {
    openActiveTile(ref);

    renderBridge();

    expect(getSupportContextSnapshot().tabHostId).toEqual({
      status: "known",
      value: ref.hostId,
    });
  });

  it("leaves the tab host unavailable for a blank tab, whose host is a placeholder", () => {
    openActiveTile(blankRef("placeholder-host"));

    renderBridge();

    expect(getSupportContextSnapshot().tabHostId).toEqual({
      status: "unavailable",
    });
  });

  it("leaves the tab host unavailable for a chat that waits for its computer", () => {
    openActiveTile({
      id: "chat-1",
      instanceId: "instance-opening",
      type: "chat-opening",
      name: "New chat",
      hostId: "placeholder-host",
    });

    renderBridge();

    expect(getSupportContextSnapshot().tabHostId).toEqual({
      status: "unavailable",
    });
  });

  it("leaves the tab host unavailable for an agent-conversation tab", () => {
    openActiveTile(
      makeAgentConversationTileRef({
        epicId: "epic-1",
        fromChatId: "launch",
        toChatId: "changelog",
        name: "Launch ⇄ Changelog",
      }),
    );

    renderBridge();

    expect(getSupportContextSnapshot().tabHostId).toEqual({
      status: "unavailable",
    });
  });

  it("leaves the tab host unavailable when there is no active tile", () => {
    renderBridge();

    const snapshot = getSupportContextSnapshot();
    expect(snapshot.hostId).toEqual({
      status: "known",
      value: "host-app-default",
    });
    expect(snapshot.tabHostId).toEqual({ status: "unavailable" });
  });
});

describe("SupportContextRegistryBridge in a task switch", () => {
  it("draws nothing", () => {
    const first = openTaskWithChat("epic-a", "model-a");
    openTaskWithChat("epic-b", "model-b");
    const commits = renderBridge();
    commits.length = 0;

    act(() => useEpicCanvasStore.getState().setActiveTab(first));

    expect(getSupportContextSnapshot().epicId).toEqual({
      status: "known",
      value: "epic-a",
    });
    expect(commits).toEqual([]);
  });

  it("names the arriving task and its own chat before anything is drawn", () => {
    const first = openTaskWithChat("epic-a", "model-a");
    openTaskWithChat("epic-b", "model-b");
    renderBridge();

    act(() => {
      useEpicCanvasStore.getState().setActiveTab(first);
      // Still inside the press: a crash while the task is drawn comes later.
      expect(getSupportContextSnapshot()).toMatchObject({
        epicId: { status: "known", value: "epic-a" },
        tabId: { status: "known", value: first },
        tabHostId: { status: "known", value: "host-of-epic-a" },
        chatId: { status: "known", value: "chat-of-epic-a" },
        model: { status: "known", value: "model-a" },
      });
    });
  });

  it("follows the model of the chat that arrived", () => {
    const first = openTaskWithChat("epic-a", "model-a");
    openTaskWithChat("epic-b", "model-b");
    renderBridge();
    act(() => useEpicCanvasStore.getState().setActiveTab(first));

    changeModel("epic-a", "model-a2");

    expect(getSupportContextSnapshot().model).toEqual({
      status: "known",
      value: "model-a2",
    });
  });

  it("learns the chat of a task whose session opens after the task is shown", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-late", "Late");
    store.openTileInTab(tabId, {
      ...recordRef("chat", "host-late"),
      id: "chat-late",
    });
    renderBridge();
    expect(getSupportContextSnapshot().model).toEqual({
      status: "unavailable",
    });

    warmEpic("epic-late", [
      chatProjection("chat-late", {
        settings: { ...PRESTART_SETTINGS, model: "model-late" },
      }),
    ]);

    expect(getSupportContextSnapshot().model).toEqual({
      status: "known",
      value: "model-late",
    });
  });
});

describe("SupportContextRegistryBridge provider facts", () => {
  const HOST_ID = "host-app-default";

  function answerWithVersion(version: string): void {
    queryClient.setQueryData(providersListQueryKey(HOST_ID), {
      providers: [
        rateLimitProviderState("openrouter", "authenticated"),
        {
          ...rateLimitProviderState("claude-code", "authenticated"),
          candidates: [
            {
              kind: "bundled",
              path: "/usr/bin/claude",
              version,
              available: true,
              versionPending: false,
            },
          ],
        },
      ],
      native: null,
    });
  }

  it("follows the provider list as it arrives, changes and fails, without a draw", async () => {
    openTaskWithChat("epic-a", "model-a");
    const commits = renderBridge();
    commits.length = 0;
    expect(getSupportContextSnapshot()).toMatchObject({
      providerSelectionClass: { status: "unavailable" },
      providerVersion: { status: "unavailable" },
    });

    answerWithVersion("1.0.0");
    expect(getSupportContextSnapshot()).toMatchObject({
      providerSelectionClass: { status: "known", value: "bundled" },
      providerVersion: { status: "known", value: "1.0.0" },
    });

    answerWithVersion("2.0.0");
    expect(getSupportContextSnapshot().providerVersion).toEqual({
      status: "known",
      value: "2.0.0",
    });

    await expect(
      queryClient.fetchQuery(
        queryOptions({
          queryKey: providersListQueryKey(HOST_ID),
          queryFn: () => Promise.reject(new Error("no answer")),
        }),
      ),
    ).rejects.toThrow("no answer");
    expect(getSupportContextSnapshot()).toMatchObject({
      providerSelectionClass: { status: "stale", value: "bundled" },
      providerVersion: { status: "stale", value: "2.0.0" },
    });
    expect(commits).toEqual([]);
  });
});
