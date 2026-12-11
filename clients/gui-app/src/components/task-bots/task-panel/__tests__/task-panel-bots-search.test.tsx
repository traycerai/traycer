import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  MockHandlerMap,
  MockMethodHandler,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

const EPIC_ID = "task-search-component";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "task-search-owner";
const BOT_ID = "task-search-bot";

let queryClient: QueryClient;
let searchHandler: MockMethodHandler<HostRpcRegistry, "chat.search">;
let client: HostClient<HostRpcRegistry>;
let tabId = "";

function messageMatch(chatId: string): ChatSearchMessageMatch {
  return {
    epicId: EPIC_ID,
    ownerUserId: OWNER_ID,
    chatId,
    title: "Needle helper",
    lifecycleState: "active",
    updatedAt: 1,
    matchCount: 1,
    best: {
      messageId: `${chatId}-message`,
      tier: "assistant",
      createdAt: 1,
      interAgent: false,
      truncated: false,
      snippet: { text: "the matching passage", highlights: [] },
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
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={tabId}
      sessionHostId={HOST_ID}
      bots={bots}
      frontBotId={null}
    />
  );
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicSessionHostClientContext.Provider value={client}>
            {props.children}
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderPanel(): void {
  render(<Panel />, { wrapper: Providers });
}

function searchInput(): HTMLInputElement {
  const input = screen.getByTestId("task-panel-bots-search-input");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("the search field is not an input");
  }
  return input;
}

function setMessageMatches(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  searchHandler = () => ({
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: [...messages],
    messageNextCursor: null,
    indexState: "complete",
  });
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmTask();
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "chat.search": (params) => searchHandler(params),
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
  setMessageMatches([]);
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  resetNegotiatedManifests();
});

describe("TaskPanelBotsTab task search", () => {
  it("shows the Bots list while blank, replaces it with title matches, and restores it when cleared", async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(screen.getByText("Bots", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );

    const input = searchInput();
    await user.type(input, "Needle");
    expect(await screen.findByText("Results", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Bots", { exact: true })).toBeNull();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );
  });

  it("clears and handles Escape only when the field is nonblank", async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = searchInput();
    await user.type(input, "needle");
    await user.keyboard("{Escape}");
    expect(input.value).toBe("");
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();

    const emptyEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(emptyEscape);
    expect(emptyEscape.defaultPrevented).toBe(false);
  });

  it("opens a message hit and stores its transcript jump under the session host and chat", async () => {
    const user = userEvent.setup();
    setMessageMatches([messageMatch(BOT_ID)]);
    renderPanel();
    await user.type(searchInput(), "passage");
    await user.click(
      await screen.findByTestId("task-panel-bots-search-message"),
    );
    const canvasStore = useEpicCanvasStore.getState();
    const openedTabId = canvasStore.resolveTabIdForEpic(EPIC_ID);
    expect(openedTabId).not.toBeNull();
    const canvas = canvasStore.canvasByTabId[openedTabId ?? ""];
    expect(canvas).toBeDefined();
    const botsPane = collectPanes(canvas?.root ?? null).find(
      (pane) => pane.role === "bots",
    );
    expect(botsPane).toBeDefined();
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(true);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({ kind: "message", messageId: `${BOT_ID}-message` });
  });

  it("shows the loading row while the host handler is pending", async () => {
    const user = userEvent.setup();
    searchHandler = () => new Promise<ChatSearchResponse>(() => undefined);
    renderPanel();
    await user.type(searchInput(), "pending");
    expect(
      await screen.findByTestId("task-panel-bots-search-loading"),
    ).toBeTruthy();
  });

  it("shows both empty messages when titles and message search have no matches", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "absent");
    // The second line comes once the host has answered with nothing.
    await screen.findByText("…and no messages match.");
    expect(screen.getByTestId("task-panel-bots-search-empty").textContent).toBe(
      "No agents match your search.…and no messages match.",
    );
  });

  it("renders a chat search handler error in an alert", async () => {
    const user = userEvent.setup();
    // A refusal the search does not retry, so the first answer is the one shown.
    searchHandler = () => {
      throw new HostRpcError({
        code: "E_INVALID_ARGUMENT",
        message: "Host unavailable",
        requestId: "task-bots-search",
        method: "chat.search",
        fatalDetails: null,
      });
    };
    renderPanel();
    await user.type(searchInput(), "failure");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Host unavailable",
    );
  });

  it("shows unsupported message search while keeping title results", async () => {
    const user = userEvent.setup();
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 6 },
    });
    renderPanel();
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-unsupported"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
  });
});
