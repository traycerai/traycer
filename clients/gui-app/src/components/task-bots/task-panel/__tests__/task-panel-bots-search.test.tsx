import * as fuzzy from "@/components/epic-canvas/sidebar/chat-search-fuzzy";
import { moveRow } from "@/lib/chats/__tests__/moving-row-fixture";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { postedJumpForChat } from "@/__tests__/posted-transcript-jump";
import {
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  THREAD_ID,
  AGENT_ID,
  STRAY_ID,
  secondSearch,
  OTHER_HOST_ID,
  queryClient,
  tabId,
  panel,
  requests,
  messageMatch,
  searchInput,
  answer,
  enterQuery,
  deferredSearch,
  debouncedSearch,
} from "./task-panel-bots-search-fixture";
import { SearchPanel, Providers } from "./task-panel-bots-search-harness";
import { Profiler, type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ChatSearchMessageMatch,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  ENG,
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  openRequestSession,
  OWNER_ACCESS,
  seatRequests,
} from "@/stores/chats/__tests__/request-test-support";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { requestPanelChatReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { chatRow } from "../../chat-rows";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { teammateTaskBots } from "../teammate-task-chats";
import { useOpenTaskBots } from "../use-task-bots";
import type { TaskBotState } from "../task-bots-model";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import * as workerIndexModule from "../worker-index";
import * as taskSearchModelModule from "../task-bots-search-model";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { create } from "zustand";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import * as taskBots from "../use-task-bots";

afterEach(() => {
  act(() => deferredSearch.setHeldQuery(null));
  act(() => debouncedSearch.setHeldQuery(null));
});

const FARAWAY_ID = "task-search-faraway";

/** Answers every request with `messages`. */
function setMessageMatches(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  panel.searchHandler = () => answer(messages);
}

/** Resolves once `count` requests have arrived and every one has been answered. */
async function answered(count: number): Promise<void> {
  await waitFor(() => {
    expect(requests).toHaveLength(count);
    expect(queryClient.isFetching()).toBe(0);
  });
}

/** Resolves once the debounced request for `query` has been answered. */
async function answeredQuery(query: string): Promise<void> {
  await waitFor(() => {
    expect(requests.some((request) => request.query === query)).toBe(true);
    expect(queryClient.isFetching()).toBe(0);
  });
}

function setAsideBot() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handle.store.setState({
    chatMigration: {
      generation: "generation-1",
      seq: 1,
      result: {
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }],
        counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
      },
      lastFinished: null,
    },
  });
}

function resultNamed(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

function sidePaneChatIds(): string[] {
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

function teammateRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "dana-user" },
    ownerHostId: "dana-host",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

describe("TaskPanelBotsTab task search", () => {
  it("clears and handles Escape only when the field is nonblank", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    const input = searchInput();
    await user.type(input, "needle");
    await user.keyboard("{Escape}");
    expect(input.value).toBe("");
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();
  });

  it("leaves Escape in an empty field to the element around the panel", async () => {
    const user = userEvent.setup();
    const heard = vi.fn<(key: string) => void>();
    render(
      <div
        role="toolbar"
        aria-label="Panel host"
        tabIndex={-1}
        onKeyDown={(event) => {
          heard(event.key);
        }}
      >
        <SearchPanel />
      </div>,
    );
    searchInput().focus();
    await user.keyboard("{Escape}");
    expect(heard).toHaveBeenCalledWith("Escape");
  });

  it.each([1, 3, 4])(
    "names the outside writer and channel on the first and expanded hits from 1.%i",
    async (minor) => {
      const user = userEvent.setup();
      recordNegotiatedHostManifest(HOST_ID, {
        "chat.search": { major: 1, minor },
      });
      const match = messageMatch(BOT_ID, "user", "Orchid-Delta-9472");
      const writer = {
        kind: "external",
        provider: "slack",
        displayName: "Mia Chen",
        place: {
          kind: "public",
          name: "#support",
          thread: null,
          threadTitle: null,
        },
      } satisfies NonNullable<typeof match.best.writer>;
      const best = { ...match.best, writer: minor === 4 ? writer : undefined };
      const other = {
        ...best,
        messageId: "other",
        writer: minor === 4 ? { ...writer, displayName: "Ari" } : undefined,
      };
      if (minor < 4) {
        const session = openRequestSession(true);
        const registry = getChatSessionRegistry();
        registry.acquire(
          {
            epicId: EPIC_ID,
            chatId: BOT_ID,
            hostId: HOST_ID,
            scopeKey: "test",
          },
          () => session.handle,
        );
        onTestFinished(() => registry.disposeAll());
        seatRequests(session, OWNER_ACCESS, []);
        const { chat } = session.handle.store.getState();
        if (!chat) throw new Error("Expected a loaded chat");
        session.handle.store.setState({
          chat: { ...chat, id: BOT_ID, userId: OWNER_ID, hostId: HOST_ID },
          messages: [best, other].map((hit, i) =>
            outsideRow({
              ...priya(hit.messageId, 1),
              name: i === 0 ? "Mia Chen" : "Ari",
              place: { ...ENG, name: writer.place.name },
            }),
          ),
        });
      }
      panel.searchHandler = (params) =>
        answer([
          {
            ...match,
            best,
            matchCount: 2,
            messages: params.scope.kind === "chat" ? [best, other] : [],
          },
        ]);
      render(<SearchPanel />);
      await user.type(searchInput(), "Orchid");
      expect(
        await screen.findByRole("button", { name: /^Mia Chen · #support:/ }),
      ).toBeTruthy();
      await user.click(
        screen.getByRole("button", { expanded: false, name: /2/ }),
      );
      expect(
        await screen.findByRole("button", { name: /^Ari · #support,/ }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: /^Mia Chen · #support,/ }),
      ).toBeTruthy();
    },
  );

  it("opens a message hit and stores its transcript jump under the session host and chat", async () => {
    const user = userEvent.setup();
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    render(<SearchPanel />);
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
    expect(postedJumpForChat(BOT_ID, HOST_ID)?.target).toEqual({
      kind: "message",
      messageId: `${BOT_ID}-message`,
    });
  });

  it("opens a bot's reply hit on a 1.1 host and stores its transcript jump to the bot's message", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    setMessageMatches([messageMatch(BOT_ID, "reply", "the release shipped")]);
    render(<SearchPanel />);
    await user.type(searchInput(), "shipped");
    const line = await screen.findByTestId("task-panel-bots-search-message");
    expect(line.getAttribute("aria-label")).toBe(
      "From the bot: the release shipped",
    );
    await user.click(line);
    expect(postedJumpForChat(BOT_ID, HOST_ID)?.target).toEqual({
      kind: "person-reply",
      messageId: `${BOT_ID}-message`,
      snippet: "the release shipped",
      at: 0,
    });
  });

  it("labels every line of an expanded bot result by who wrote it, and opens the reply line as a person-reply jump", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const reply = messageMatch(BOT_ID, "reply", "the release shipped").best;
    const typed = {
      ...messageMatch(BOT_ID, "user", "did the release go out").best,
      messageId: `${BOT_ID}-typed`,
    };
    panel.searchHandler = (params) => {
      const match = messageMatch(BOT_ID, "reply", "the release shipped");
      return answer([
        {
          ...match,
          matchCount: 2,
          messages: params.scope.kind === "chat" ? [reply, typed] : [],
        },
      ]);
    };
    render(<SearchPanel />);
    await user.type(searchInput(), "release");
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    const lines = await screen.findAllByRole("button", {
      name: /^(From the bot|You),/,
    });
    expect(lines.map((line) => line.textContent)).toEqual([
      expect.stringMatching(/^Bot/),
      expect.stringMatching(/^You/),
    ]);
    for (const line of lines) {
      expect(line.textContent).not.toContain("Needle helper");
    }

    onTestFinished(() =>
      useTaskPanelStore.getState().setShowWorkers(tabId, false),
    );
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    expect(
      await screen.findAllByRole("button", { name: /^(From the bot|You),/ }),
    ).toHaveLength(2);
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, false));
    expect(
      await screen.findAllByRole("button", { name: /^(From the bot|You),/ }),
    ).toHaveLength(2);

    await user.click(lines[0]);
    expect(postedJumpForChat(BOT_ID, HOST_ID)?.target).toEqual({
      kind: "person-reply",
      messageId: `${BOT_ID}-message`,
      snippet: "the release shipped",
      at: 0,
    });
  });

  it("shows the loading row while the host handler is pending", async () => {
    const user = userEvent.setup();
    panel.searchHandler = () =>
      new Promise<ChatSearchResponse>(() => undefined);
    render(<SearchPanel />);
    await user.type(searchInput(), "pending");
    expect(
      await screen.findByTestId("task-panel-bots-search-loading"),
    ).toBeTruthy();
  });

  it("shows both empty messages when titles and message search have no matches", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "absent");
    // The second line comes once the host has answered with nothing.
    await screen.findByText("…and no messages match.");
    const empty = within(screen.getByTestId("task-panel-bots-search-empty"));
    expect(
      empty.getByText("No bots or threads match your search."),
    ).toBeTruthy();
    expect(empty.getByText("…and no messages match.")).toBeTruthy();
    expect(empty.getByRole("button", { name: /^All tasks/ })).toBeTruthy();
  });

  it("renders a chat search handler error in an alert", async () => {
    const user = userEvent.setup();
    // A refusal the search does not retry, so the first answer is the one shown.
    panel.searchHandler = () => {
      throw new HostRpcError({
        code: "E_INVALID_ARGUMENT",
        message: "Host unavailable",
        requestId: "task-bots-search",
        method: "chat.search",
        fatalDetails: null,
      });
    };
    render(<SearchPanel />);
    await user.type(searchInput(), "failure");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Message search isn't available right now.",
    );
  });

  it("shows unsupported message search while keeping title results", async () => {
    const user = userEvent.setup();
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 6 },
    });
    render(<SearchPanel />);
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-unsupported"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
  });

  it("asks a 1.0 host once, for the person's own words", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 0 },
    });
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    render(<SearchPanel />);
    await enterQuery(user, "passage");
    await screen.findByTestId("task-panel-bots-search-message");
    await answered(1);
    expect(
      requests.map(({ tiers, roleFilter }) => [tiers, roleFilter]),
    ).toEqual([[["user"], "human"]]);
  });

  it("asks a 1.1 host once, for the person's conversation, replies included", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    render(<SearchPanel />);
    await enterQuery(user, "passage");
    await screen.findByTestId("task-panel-bots-search-message");
    await answered(1);
    expect(
      requests.map(({ tiers, roleFilter }) => [tiers, roleFilter]),
    ).toEqual([[["user", "reply"], "person"]]);
  });

  it("offers Show more when the own-words page holds only hits the panel drops, and shows the next page's bot hit", async () => {
    const user = userEvent.setup();
    panel.searchHandler = (params) =>
      params.messageCursor === null
        ? {
            ...answer([messageMatch(AGENT_ID, "user", "the worker passage")]),
            messageNextCursor: "page-2",
          }
        : answer([messageMatch(BOT_ID, "user", "the later passage")]);
    render(<SearchPanel />);
    await enterQuery(user, "passage");
    await answered(1);
    expect(screen.queryByTestId("task-panel-bots-search-message")).toBeNull();
    await user.click(
      await screen.findByRole("button", { name: "Show more matches" }),
    );
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("the later passage");
    await answered(2);
    expect(requests.map(({ cursor }) => cursor)).toEqual([null, "page-2"]);
    expect(requests.every(({ tiers }) => tiers !== null)).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();
  });

  it("offers no Show more and says no messages match when the own-words answer is empty and exhausted", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await enterQuery(user, "absent");
    await screen.findByText("…and no messages match.");
    await answered(1);
    expect(
      screen.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();
    expect(requests).toHaveLength(1);
    expect(requests[0].tiers).not.toBeNull();
  });

  it.each([false, true])(
    "keeps message-only page expansion for an appended space and resets it for normalized query changes (workers=%s)",
    async (showWorkers) => {
      const user = userEvent.setup();
      const match = messageMatch(BOT_ID, "user", "first orchid passage");
      const second = {
        ...match.best,
        messageId: "second-page",
        snippet: { text: "second orchid passage", highlights: [] },
      };
      panel.searchHandler = (params) => {
        const chat = params.scope.kind === "chat";
        const next = params.messageCursor !== null;
        return {
          ...answer([
            {
              ...match,
              matchCount: params.query === "orchid passage" ? 3 : 2,
              messages: chat ? [next ? second : match.best] : [],
            },
          ]),
          messageNextCursor: chat && !next ? "second-page" : null,
        };
      };
      onTestFinished(() => {
        useTaskPanelStore.getState().setShowWorkers(tabId, false);
      });
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(tabId, showWorkers),
      );
      render(<SearchPanel />);
      const input = searchInput();
      await user.type(input, "orchid");
      await user.click(
        await screen.findByRole("button", { expanded: false, name: /2/ }),
      );
      await user.click(
        await screen.findByRole("button", { name: "Show more matches" }),
      );
      await screen.findByText("second orchid passage");
      expect(
        screen.getByRole("button", { expanded: true, name: /2/ }),
      ).toBeTruthy();

      await user.type(input, " ");
      expect(
        await screen.findByRole("button", { expanded: true, name: /2/ }),
      ).toBeTruthy();
      expect(screen.getByText("second orchid passage")).toBeTruthy();

      await user.type(input, "passage");
      await answeredQuery("orchid passage");
      await screen.findByRole("button", { expanded: false, name: /3/ });
      expect(screen.queryByText("second orchid passage")).toBeNull();
      fireEvent.change(input, { target: { value: "orchid" } });
      await screen.findByRole("button", { expanded: false, name: /2/ });
      expect(screen.queryByText("second orchid passage")).toBeNull();
    },
  );

  it("shows the error of a failed own-words request, with no all-text request", async () => {
    const user = userEvent.setup();
    panel.searchHandler = () => {
      throw new HostRpcError({
        code: "E_INVALID_ARGUMENT",
        message: "Host unavailable",
        requestId: "task-bots-search",
        method: "chat.search",
        fatalDetails: null,
      });
    };
    render(<SearchPanel />);
    await enterQuery(user, "failure");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Message search isn't available right now.",
    );
    await answered(1);
    expect(requests.every(({ tiers }) => tiers !== null)).toBe(true);
  });

  it.each([false, true] as const)(
    "keeps message expansion through archive regrouping only with workers enabled (workers=%s)",
    async (showWorkers) => {
      const user = userEvent.setup();
      const match = messageMatch(BOT_ID, "user", "orchid passage");
      const second = {
        ...match.best,
        messageId: "archive-regroup-second",
        snippet: { text: "orchid follow-up", highlights: [] },
      };
      panel.searchHandler = (params) => ({
        ...answer([
          {
            ...match,
            matchCount: 2,
            messages: params.scope.kind === "chat" ? [match.best, second] : [],
          },
        ]),
      });
      onTestFinished(() => {
        useTaskPanelStore.getState().setShowWorkers(tabId, false);
      });
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(tabId, showWorkers),
      );
      render(<SearchPanel />);
      const input = searchInput();
      await user.type(input, "orchid");
      await user.click(
        await screen.findByRole("button", { expanded: false, name: /2/ }),
      );
      expect(await screen.findByText("orchid follow-up")).toBeTruthy();

      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const bot = handle.store.getState().chats.byId[BOT_ID];
      expect(bot.hostId).toBe(HOST_ID);
      expect(bot.userId).toBe(OWNER_ID);
      act(() => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: { ...state.chats.byId, [BOT_ID]: { ...bot, archivedAt: 9 } },
          },
        }));
      });

      const other = await screen.findByRole("region", {
        name: "Other bots and threads in this task",
      });
      if (showWorkers) await within(other).findByText("orchid follow-up");
      else expect(within(other).queryByText("orchid follow-up")).toBeNull();
      expect(
        within(other).getByRole("button", {
          expanded: showWorkers,
          name: /2/,
        }),
      ).toBeTruthy();
    },
  );

  it.each([null, 9] as const)(
    "keeps pages across worker toggles and focus on enable and regroup for a null-host bot with archivedAt=%s",
    async (archivedAt) => {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const bot = handle.store.getState().chats.byId[BOT_ID];
      const first = messageMatch(BOT_ID, "user", "marigold first passage");
      const second = {
        ...first.best,
        messageId: "marigold-second",
        snippet: { text: "marigold second passage", highlights: [] },
      };
      const chatCursors: Array<string | null> = [];
      panel.searchHandler = (params) => {
        const chat = params.scope.kind === "chat";
        if (chat) chatCursors.push(params.messageCursor);
        return {
          ...answer([
            {
              ...first,
              matchCount: 2,
              messages: chat
                ? [params.messageCursor === null ? first.best : second]
                : [],
            },
          ]),
          messageNextCursor:
            chat && params.messageCursor === null ? "marigold-next" : null,
        };
      };
      onTestFinished(() => {
        useTaskPanelStore.getState().setShowWorkers(tabId, false);
      });
      const publishBot = (stamp: number | null) => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [BOT_ID]: { ...bot, hostId: null, archivedAt: stamp },
            },
          },
        }));
      };
      act(() => publishBot(archivedAt));
      render(<SearchPanel />);
      await enterQuery(user, "marigold");
      await user.click(
        await screen.findByRole("button", { expanded: false, name: /2/ }),
      );
      await user.click(
        await screen.findByRole("button", { name: "Show more matches" }),
      );
      const message = { name: /You,.*marigold second passage/ };
      const secondPage = await screen.findByRole("button", message);
      act(() => secondPage.focus());
      expect(document.activeElement).toBe(secondPage);

      act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
      expect(
        screen.getByRole("button", { expanded: true, name: /2/ }),
      ).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", message));

      act(() => publishBot(archivedAt === null ? 9 : null));
      const regroupedSecondPage = screen.getByRole("button", message);
      expect(document.activeElement).toBe(regroupedSecondPage);
      expect(
        screen.getByRole("button", { expanded: true, name: /2/ }),
      ).toBeTruthy();

      act(() => useTaskPanelStore.getState().setShowWorkers(tabId, false));
      expect(
        screen.getByRole("button", { expanded: true, name: /2/ }),
      ).toBeTruthy();
      expect(screen.getByRole("button", message)).toBeTruthy();
      expect(chatCursors).toEqual([null, "marigold-next"]);
    },
  );

  it("keeps the native result and message names with workers off", async () => {
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    render(<SearchPanel />);
    await enterQuery(userEvent.setup(), "passage");
    const results = within(
      await screen.findByRole("region", { name: "Results" }),
    );
    for (const name of ["Bot:Needle helper", "You: the matching passage"]) {
      expect(
        (await results.findByRole("button", { name, description: "" }))
          .localName,
      ).toBe("button");
    }
  });

  it("shows the message line of a bot's own-words hit", async () => {
    const user = userEvent.setup();
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    render(<SearchPanel />);
    await user.type(searchInput(), "Needle");
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("the matching passage");
  });

  it("shows the message hit of a bot whose title matches too", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 2 },
    });
    // As the host answers: asked for with the titles, the messages leave out a
    // chat whose title matches.
    panel.searchHandler = (params) =>
      answer(
        params.chatLimit === null
          ? [messageMatch(BOT_ID, "user", "the needle passage")]
          : [],
      );
    render(<SearchPanel />);
    await enterQuery(user, "Needle");
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("the needle passage");
  });

  it("asks the host nothing for a blank box", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "   ");
    expect(screen.getByText("Bots", { exact: true })).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it("asks the host nothing for one character, which still matches titles", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "z");
    expect(
      await screen.findByTestId("task-panel-bots-search-result"),
    ).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it("keeps stale rows usable during rapid typing and replays Enter", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "Needle" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("Needle");
    const oldResult = resultNamed(/Needle helper/);
    oldResult.focus();
    act(() => debouncedSearch.setHeldQuery("Needle"));
    act(() => deferredSearch.setHeldQuery("Needle"));

    const nextQuery = "Needle helper";
    for (let length = 7; length <= nextQuery.length; length += 1) {
      fireEvent.change(input, {
        target: { value: nextQuery.slice(0, length) },
      });
    }

    expect(input.value).toBe(nextQuery);
    expect(resultNamed(/Needle helper/).getAttribute("disabled")).toBeNull();
    await user.keyboard("{Enter}");
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);
    onTestFinished(() =>
      useTaskPanelStore.getState().setShowWorkers(tabId, false),
    );
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    act(() => deferredSearch.setHeldQuery(nextQuery));
    act(() => debouncedSearch.setHeldQuery(nextQuery));
    await answeredQuery(nextQuery);
    await waitFor(() => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      expect(
        Object.values(canvas?.tilesByInstanceId ?? {}).filter(
          (tile) => tile?.id === BOT_ID,
        ),
      ).toHaveLength(1);
    });
  });

  it("drops a stale click when its chat is absent from fresh results", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "Needle" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("Needle");
    act(() => deferredSearch.setHeldQuery("Needle"));
    act(() => debouncedSearch.setHeldQuery("Needle"));
    fireEvent.change(input, { target: { value: "Zeta" } });
    const oldBotRows = screen
      .queryAllByTestId("task-panel-bots-search-result")
      .filter((row) => row.getAttribute("data-result-kind") === "bot");
    expect(oldBotRows).toHaveLength(1);

    await user.click(within(oldBotRows[0]).getByRole("button"));
    act(() => deferredSearch.setHeldQuery("Zeta"));
    act(() => debouncedSearch.setHeldQuery("Zeta"));
    await waitFor(() => {
      expect(
        screen
          .queryAllByTestId("task-panel-bots-search-result")
          .filter((row) => row.getAttribute("data-result-kind") === "bot"),
      ).toHaveLength(0);
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(false);
  });

  it("does not replay a message-only row from the previous debounced request", async () => {
    const user = userEvent.setup();
    panel.searchHandler = (params) =>
      params.query === "passage"
        ? answer([messageMatch(BOT_ID, "user", "the old passage")])
        : answer([]);
    act(() => debouncedSearch.setHeldQuery("passage"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "passage" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("passage");

    act(() => deferredSearch.setHeldQuery("passage"));
    act(() => debouncedSearch.setHeldQuery("passage"));
    const staleRow = resultNamed(/Needle helper/);
    fireEvent.change(input, { target: { value: "no hit" } });
    expect(staleRow.isConnected).toBe(false);

    // The old message row leaves immediately, before B debounces.
    await user.click(staleRow);
    act(() => deferredSearch.setHeldQuery("no hit"));
    expect(requests.some(({ query }) => query === "no hit")).toBe(false);
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);
    act(() => debouncedSearch.setHeldQuery("no hit"));
    await answeredQuery("no hit");
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);
  });

  it("does not resurrect a queued activation after another query commits", async () => {
    const user = userEvent.setup();
    panel.searchHandler = (params) =>
      params.query === "passage"
        ? answer([messageMatch(BOT_ID, "user", "the old passage")])
        : answer([messageMatch(BOT_ID, "user", "the later passage")]);
    act(() => debouncedSearch.setHeldQuery("passage"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "passage" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("passage");

    act(() => deferredSearch.setHeldQuery("passage"));
    act(() => debouncedSearch.setHeldQuery("passage"));
    const staleRow = resultNamed(/Needle helper/);
    fireEvent.change(input, { target: { value: "unmatched" } });
    expect(staleRow.isConnected).toBe(false);
    act(() => deferredSearch.setHeldQuery("unmatched"));
    await user.click(staleRow);

    act(() => deferredSearch.setHeldQuery("another query"));
    fireEvent.change(input, { target: { value: "another query" } });
    act(() => debouncedSearch.setHeldQuery("unmatched"));
    act(() => deferredSearch.setHeldQuery("unmatched"));
    fireEvent.change(input, { target: { value: "unmatched" } });
    await answeredQuery("unmatched");

    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);
  });

  it("supersedes a queued row when a fresh title result opens during message loading", async () => {
    const user = userEvent.setup();
    const loneId = "task-search-lone-reply-thread-pending";
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    const lone = chatProjection(loneId, {
      title: "Lone reply thread",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
    });
    act(() => {
      handle.store.setState({
        chats: {
          byId: { ...chats.byId, [loneId]: lone },
          allIds: [...chats.allIds, loneId],
        },
      });
    });
    let resolveNeedle: (response: ChatSearchResponse) => void = () => undefined;
    panel.searchHandler = (params) =>
      params.query === "passage"
        ? answer([messageMatch(loneId, "user", "the old passage")])
        : new Promise<ChatSearchResponse>((resolve) => {
            resolveNeedle = resolve;
          });
    act(() => debouncedSearch.setHeldQuery("passage"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "passage" } });
    await screen.findByRole("button", { name: /Lone reply thread/ });
    await answeredQuery("passage");

    act(() => deferredSearch.setHeldQuery("passage"));
    act(() => debouncedSearch.setHeldQuery("passage"));
    const staleRow = resultNamed(/Lone reply thread/);
    fireEvent.change(input, { target: { value: "Needle" } });
    expect(staleRow.isConnected).toBe(false);
    await user.click(staleRow);
    act(() => deferredSearch.setHeldQuery("Needle"));
    act(() => debouncedSearch.setHeldQuery("Needle"));
    await waitFor(() => {
      expect(requests.some(({ query }) => query === "Needle")).toBe(true);
    });
    await user.click(resultNamed(/Needle helper/));
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(true);

    resolveNeedle(answer([messageMatch(loneId, "user", "the new passage")]));
    await answeredQuery("Needle");
    await screen.findByRole("button", { name: /Lone reply thread/ });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(sidePaneChatIds()).not.toContain(loneId);
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(true);
  });

  it("cancels a queued title row when Search all tasks opens", async () => {
    const user = userEvent.setup();
    let resolveFresh: (response: ChatSearchResponse) => void = () => undefined;
    panel.searchHandler = (params) =>
      params.query === "Needle"
        ? answer([messageMatch(BOT_ID, "user", "the old passage")])
        : new Promise<ChatSearchResponse>((resolve) => {
            resolveFresh = resolve;
          });
    act(() => debouncedSearch.setHeldQuery("Needle"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "Needle" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("Needle");

    act(() => deferredSearch.setHeldQuery("Needle"));
    act(() => debouncedSearch.setHeldQuery("Needle"));
    fireEvent.change(input, { target: { value: "fresh" } });
    await user.click(resultNamed(/Needle helper/));
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);

    await user.click(screen.getByRole("button", { name: /^All tasks/ }));
    expect(useChatSearchStore.getState()).toMatchObject({
      open: true,
      scope: "all-accessible-tasks",
      initialQuery: "fresh",
    });

    act(() => deferredSearch.setHeldQuery("fresh"));
    act(() => debouncedSearch.setHeldQuery("fresh"));
    await waitFor(() => {
      expect(requests.some(({ query }) => query === "fresh")).toBe(true);
    });
    resolveFresh(answer([messageMatch(BOT_ID, "user", "the fresh passage")]));
    await answeredQuery("fresh");
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);
  });

  it("drops a stale click on a non-best expanded message", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const reply = messageMatch(BOT_ID, "reply", "the release shipped").best;
    const typed = {
      ...messageMatch(BOT_ID, "user", "did the release go out").best,
      messageId: `${BOT_ID}-typed`,
    };
    panel.searchHandler = (params) =>
      params.query === "release"
        ? answer([
            {
              ...messageMatch(BOT_ID, "reply", "the release shipped"),
              matchCount: 2,
              messages: params.scope.kind === "chat" ? [reply, typed] : [],
            },
          ])
        : answer([messageMatch(BOT_ID, "reply", "the release shipped")]);
    act(() => debouncedSearch.setHeldQuery("release"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "release" } });
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    await screen.findAllByRole("button", { name: /^(From the bot|You),/ });

    act(() => deferredSearch.setHeldQuery("release"));
    act(() => debouncedSearch.setHeldQuery("release"));
    const selectedLine = screen.getByRole("button", { name: /^You,/ });
    fireEvent.change(input, { target: { value: "unmatched" } });
    expect(selectedLine.isConnected).toBe(false);
    await user.click(selectedLine);
    act(() => deferredSearch.setHeldQuery("unmatched"));
    act(() => debouncedSearch.setHeldQuery("unmatched"));
    await answeredQuery("unmatched");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^You,/ })).toBeNull();
    });
    expect(postedJumpForChat(BOT_ID, HOST_ID)?.target).toBeUndefined();
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(false);
  });

  it("opens the selected non-best message when a trailing space keeps its request", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const reply = messageMatch(BOT_ID, "reply", "the release shipped").best;
    const typed = {
      ...messageMatch(BOT_ID, "user", "did the release go out").best,
      messageId: `${BOT_ID}-typed`,
    };
    panel.searchHandler = (params) =>
      answer([
        {
          ...messageMatch(BOT_ID, "reply", "the release shipped"),
          matchCount: 2,
          messages: params.scope.kind === "chat" ? [reply, typed] : [],
        },
      ]);
    act(() => debouncedSearch.setHeldQuery("release"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "release" } });
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    await screen.findAllByRole("button", { name: /^(From the bot|You),/ });
    await answeredQuery("release");
    const requestCount = requests.length;
    act(() => deferredSearch.setHeldQuery("release"));

    fireEvent.change(input, { target: { value: "release " } });
    await user.click(screen.getByRole("button", { name: /^You,/ }));
    act(() => deferredSearch.setHeldQuery("release "));

    await waitFor(() => {
      expect(postedJumpForChat(BOT_ID, HOST_ID)?.target).toEqual({
        kind: "message",
        messageId: typed.messageId,
      });
    });
    expect(requests).toHaveLength(requestCount);
  });

  it("opens a thread result in the task's side pane", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "Zeta");
    await user.click(resultNamed(/^Thread of Needle helper:\s*Zeta review$/));
    expect(sidePaneChatIds()).toEqual([THREAD_ID]);
  });

  it("hides worker title hits while off, then finds them while on and hides them again", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "Omega");
    await screen.findByTestId("task-panel-bots-search-empty");
    expect(screen.queryByRole("button", { name: /Omega runner/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Results" })).toBeNull();

    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    expect(resultNamed(/Omega runner/)).toBeTruthy();
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, false));
    await screen.findByTestId("task-panel-bots-search-empty");
    expect(screen.queryByRole("button", { name: /Omega runner/ })).toBeNull();

    await user.clear(searchInput());
    await user.type(searchInput(), "Needle");
    expect(resultNamed(/^Bot:\s*Needle helper$/)).toBeTruthy();
    await user.clear(searchInput());
    await user.type(searchInput(), "Zeta");
    expect(
      resultNamed(/^Thread of Needle helper:\s*Zeta review$/),
    ).toBeTruthy();
  });

  it.each([false, true])(
    "uses ordinary archived search with workers off (set aside=%s)",
    async (setAside) => {
      const user = userEvent.setup();
      const matcher = vi.spyOn(fuzzy, "chatSearchMatcher");
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const { chats } = handle.store.getState();
      const bot = chats.byId[BOT_ID];
      onTestFinished(() => {
        matcher.mockRestore();
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(
            EPIC_ID,
            CHAT_ARCHIVE_VISIBILITY.Unarchived,
          );
      });
      act(() => {
        handle.store.setState({
          chats: {
            ...chats,
            byId: { ...chats.byId, [BOT_ID]: { ...bot, archivedAt: 9 } },
          },
        });
        if (setAside) setAsideBot();
        useTaskPanelStore.getState().setShowWorkers(tabId, false);
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(
            EPIC_ID,
            CHAT_ARCHIVE_VISIBILITY.Unarchived,
          );
      });
      render(<SearchPanel />);
      await enterQuery(user, "Needle helper");
      await screen.findByTestId("task-panel-bots-search-empty");
      const candidates = () => matcher.mock.lastCall?.[0].map((row) => row.id);
      expect(candidates()).not.toContain(BOT_ID);
      act(() => {
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
      });
      const row = resultNamed(/Needle helper/);
      expect(candidates()).toContain(BOT_ID);
      expect(row.closest("li")?.dataset.resultKind).toBe("other");
      expect(row.hasAttribute("disabled")).toBe(false);
      if (setAside) {
        expect(row.querySelector(".lucide-lock")).not.toBeNull();
        moveRow(EPIC_ID, BOT_ID);
        expect(within(row).queryByTestId("bot-activity-word")).toBeNull();
      } else {
        await user.click(row);
        const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        expect(
          Object.values(canvas?.tilesByInstanceId ?? {}).some(
            (tile) => tile?.id === BOT_ID,
          ),
        ).toBe(true);
      }
    },
  );

  it("keeps nested worker headings attributed and reuses the structural index across archive and activity changes", async () => {
    const user = userEvent.setup();
    const indexSpy = vi.spyOn(workerIndexModule, "indexWorkers");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    onTestFinished(() => {
      indexSpy.mockRestore();
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
      __resetAgentActivityStoreForTests();
    });
    const nested = (
      id: string,
      title: string,
      parentId: string,
      archivedAt: number | null,
    ) =>
      chatProjection(id, {
        title,
        userId: OWNER_ID,
        hostId: HOST_ID,
        parentId,
        chatKind: "agent",
        archivedAt,
      });
    const secondBot = chatProjection("search-second-bot", {
      title: "Second helper",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    });
    const removedBot = chatProjection("search-removed-bot", {
      title: "Removed helper",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
      archivedAt: 9,
    });
    const added = [
      nested("worker-A", "Quasar A", BOT_ID, null),
      nested("worker-B", "Quasar B", "worker-A", 9),
      nested("worker-C", "Quasar C", "worker-B", null),
      secondBot,
      nested("second-worker", "Quasar second", secondBot.id, null),
      removedBot,
      nested("removed-worker", "Quasar removed", removedBot.id, null),
    ];
    act(() => {
      handle.store.setState({
        chats: {
          byId: {
            ...chats.byId,
            ...Object.fromEntries(added.map((row) => [row.id, row])),
          },
          allIds: [...chats.allIds, ...added.map((row) => row.id)],
        },
      });
      useTaskPanelStore.getState().setShowWorkers(tabId, true);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
    });
    render(<SearchPanel />);
    await user.type(searchInput(), "Quasar");
    await screen.findByRole("region", { name: "Results" });
    expect(resultNamed(/^Worker of Needle helper:\s*Quasar A$/)).toBeTruthy();
    expect(
      resultNamed(/^Worker of Second helper:\s*Quasar second$/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: /Quasar B|Quasar C|Quasar removed/,
      }),
    ).toBeNull();
    const indexed = indexSpy.mock.calls.length;
    expect(indexed).toBeGreaterThan(0);

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
    });
    expect(resultNamed(/^Worker of Needle helper:\s*Quasar B$/)).toBeTruthy();
    expect(resultNamed(/^Worker of Needle helper:\s*Quasar C$/)).toBeTruthy();
    expect(
      resultNamed(/^Worker of Removed helper:\s*Quasar removed$/),
    ).toBeTruthy();
    expect(indexSpy).toHaveBeenCalledTimes(indexed);
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: ["worker-C"],
            turn: ["worker-C"],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });
    expect(resultNamed(/^Worker of Needle helper:\s*Quasar C$/)).toBeTruthy();
    expect(indexSpy).toHaveBeenCalledTimes(indexed);
  });

  it("searches background workers through an archived path and drops inactive or archived leaves", async () => {
    const user = userEvent.setup();
    const indexSpy = vi.spyOn(workerIndexModule, "indexWorkers");
    const searchIndexSpy = vi.spyOn(taskSearchModelModule, "taskSearchIndex");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    const nested = (
      id: string,
      title: string,
      parentId: string,
      archivedAt: number | null,
    ) =>
      chatProjection(id, {
        title,
        userId: OWNER_ID,
        hostId: HOST_ID,
        parentId,
        chatKind: "agent",
        archivedAt,
      });
    const archivedStarter = nested(
      "archived-starter",
      "Quartz context",
      BOT_ID,
      9,
    );
    const background = nested(
      "background-leaf",
      "Quartz background",
      archivedStarter.id,
      null,
    );
    const inactive = nested(
      "inactive-leaf",
      "Quartz inactive",
      archivedStarter.id,
      null,
    );
    const archivedLeaf = nested(
      "archived-leaf",
      "Quartz archived",
      archivedStarter.id,
      10,
    );
    onTestFinished(() => {
      indexSpy.mockRestore();
      searchIndexSpy.mockRestore();
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
      __resetAgentActivityStoreForTests();
    });
    act(() => {
      handle.store.setState({
        chats: {
          byId: {
            ...chats.byId,
            [archivedStarter.id]: archivedStarter,
            [background.id]: background,
            [inactive.id]: inactive,
            [archivedLeaf.id]: archivedLeaf,
          },
          allIds: [
            ...chats.allIds,
            archivedStarter.id,
            background.id,
            inactive.id,
            archivedLeaf.id,
          ],
        },
      });
      useTaskPanelStore.getState().setShowWorkers(tabId, true);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [background.id, archivedLeaf.id],
            turn: [],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });

    render(<SearchPanel />);
    await user.type(searchInput(), "Quartz");
    expect(
      await screen.findByRole("button", {
        name: /^Worker of Needle helper:\s*Quartz background$/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /^Worker of Needle helper:\s*Quartz context$/,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: /Quartz inactive|Quartz archived/,
      }),
    ).toBeNull();
    const indexed = indexSpy.mock.calls.length;
    const searchIndexed = searchIndexSpy.mock.calls.length;

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
    });
    expect(
      screen.getByRole("button", {
        name: /^Worker of Needle helper:\s*Quartz background$/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /^Worker of Needle helper:\s*Quartz archived$/,
      }),
    ).toBeTruthy();
    expect(indexSpy).toHaveBeenCalledTimes(indexed);
    expect(searchIndexSpy).toHaveBeenCalledTimes(searchIndexed);

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
    });
    expect(
      screen.queryByRole("button", {
        name: /Quartz archived/,
      }),
    ).toBeNull();
    expect(indexSpy).toHaveBeenCalledTimes(indexed);
    expect(searchIndexSpy).toHaveBeenCalledTimes(searchIndexed);

    act(() => {
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [],
            turn: [],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });
    await screen.findByTestId("task-panel-bots-search-empty");
    expect(indexSpy).toHaveBeenCalledTimes(indexed);
    expect(searchIndexSpy).toHaveBeenCalledTimes(searchIndexed);
  });

  it("finds archived bot and thread titles with their active worker while excluding an archived worker", async () => {
    const user = userEvent.setup();
    const indexSpy = vi.spyOn(workerIndexModule, "indexWorkers");
    const searchIndexSpy = vi.spyOn(taskSearchModelModule, "taskSearchIndex");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    const archivedBot = chatProjection("archived-search-root", {
      title: "Saffron archived root",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
      archivedAt: 9,
    });
    const archivedThread = chatProjection("archived-search-thread", {
      title: "Saffron archived thread",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: archivedBot.id,
      firstMessageAt: null,
      archivedAt: 10,
    });
    const activeWorker = chatProjection("active-root-worker", {
      title: "Saffron thread worker",
      userId: OWNER_ID,
      hostId: HOST_ID,
      parentId: archivedThread.id,
      chatKind: "agent",
    });
    const archivedWorker = chatProjection("archived-root-worker", {
      title: "Saffron archived worker",
      userId: OWNER_ID,
      hostId: HOST_ID,
      parentId: archivedBot.id,
      chatKind: "agent",
      archivedAt: 10,
    });
    const match = messageMatch(archivedThread.id, "user", "Saffron body");
    const secondMessage = {
      ...match.best,
      messageId: "second-message",
      snippet: { text: "Saffron follow-up", highlights: [] },
    };
    panel.searchHandler = (params) => {
      const chat = params.scope.kind === "chat";
      const next = params.messageCursor !== null;
      return {
        ...answer([
          {
            ...match,
            matchCount: 2,
            messages: chat ? [next ? secondMessage : match.best] : [],
          },
        ]),
        messageNextCursor: chat && !next ? "saffron-page-2" : null,
      };
    };
    onTestFinished(() => {
      indexSpy.mockRestore();
      searchIndexSpy.mockRestore();
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
      __resetAgentActivityStoreForTests();
    });
    act(() => {
      handle.store.setState({
        chats: {
          byId: {
            ...chats.byId,
            [archivedBot.id]: archivedBot,
            [archivedThread.id]: archivedThread,
            [activeWorker.id]: activeWorker,
            [archivedWorker.id]: archivedWorker,
          },
          allIds: [
            ...chats.allIds,
            archivedBot.id,
            archivedThread.id,
            activeWorker.id,
            archivedWorker.id,
          ],
        },
      });
      useTaskPanelStore.getState().setShowWorkers(tabId, true);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [activeWorker.id, archivedWorker.id],
            turn: [activeWorker.id, archivedWorker.id],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });

    render(<SearchPanel />);
    await user.type(searchInput(), "Saffron");
    expect(resultNamed(/^Bot:\s*Saffron archived root$/)).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /^Worker of Saffron archived root:\s*Saffron thread worker$/,
      }),
    ).toBeTruthy();
    expect(resultNamed(/^Thread:\s*Saffron archived thread$/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Saffron archived worker/ }),
    ).toBeNull();
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Show more matches" }),
    );
    await screen.findByText("Saffron follow-up");
    const focusedMessage = await screen.findByRole("button", {
      name: /You,.*Saffron follow-up/,
    });
    act(() => focusedMessage.focus());
    expect(document.activeElement).toBe(focusedMessage);
    const indexedWorkers = indexSpy.mock.calls.length;
    const indexedSearches = searchIndexSpy.mock.calls.length;

    act(() => {
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [],
            turn: [],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });
    const otherResults = await screen.findByRole("region", {
      name: "Other bots and threads in this task",
    });
    expect(
      within(otherResults).getByRole("button", { expanded: true, name: /2/ }),
    ).toBeTruthy();
    await within(otherResults).findByText("Saffron follow-up");
    const returnedMessage = await within(otherResults).findByRole("button", {
      name: /You,.*Saffron follow-up/,
    });
    expect(document.activeElement).toBe(returnedMessage);
    await user.keyboard("{Enter}");
    expect(postedJumpForChat(archivedThread.id, HOST_ID)?.target).toEqual({
      kind: "message",
      messageId: "second-message",
    });
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [activeWorker.id],
            turn: [activeWorker.id],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });
    await within(screen.getByRole("region", { name: "Results" })).findByText(
      "Saffron follow-up",
    );
    expect(indexSpy).toHaveBeenCalledTimes(indexedWorkers);
    expect(searchIndexSpy).toHaveBeenCalledTimes(indexedSearches);
  });

  it("finds no worker and no unknown chat by a message", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(AGENT_ID, "user", "the matching passage"),
      messageMatch(STRAY_ID, "user", "the matching passage"),
    ]);
    render(<SearchPanel />);
    await enterQuery(user, "passage");
    await screen.findByText("Some hosts could not be searched.");
    expect(screen.queryByText("…and no messages match.")).toBeNull();
    expect(
      screen.queryByRole("region", {
        name: "Other bots and threads in this task",
      }),
    ).toBeNull();
    expect(screen.queryByTestId("task-panel-bots-search-message")).toBeNull();
  });

  it("lands a reply hit on an archived thread under Other chats on its send, as an open one does", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const LONE = "task-search-lone-reply-thread";
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    const lone = chatProjection(LONE, {
      title: "Lone reply thread",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
      archivedAt: 9,
    });
    act(() => {
      handle.store.setState({
        chats: {
          byId: { ...chats.byId, [LONE]: lone },
          allIds: [...chats.allIds, LONE],
        },
      });
    });
    setMessageMatches([
      {
        ...messageMatch(LONE, "reply", "the release shipped"),
        title: lone.title,
      },
    ]);
    render(<SearchPanel />);
    await user.type(searchInput(), "shipped");
    const region = await screen.findByRole("region", {
      name: "Other bots and threads in this task",
    });
    await user.click(
      within(region).getByRole("button", { name: /Lone reply thread/ }),
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const tiles = Object.values(canvas?.tilesByInstanceId ?? {});
    const placed = tiles.find(
      (tile) => tile?.id === LONE && tile.hostId === HOST_ID,
    );
    if (placed === undefined)
      throw new Error("the archived thread did not open");
    const pending = useChatTranscriptJumpStore.getState().requestsByTileId;
    expect(Object.keys(pending)).toEqual([placed.instanceId]);
    expect(pending[placed.instanceId]?.target).toEqual({
      kind: "person-reply",
      messageId: `${LONE}-message`,
      snippet: "the release shipped",
      at: 0,
    });
  });

  it.each([
    { archived: false, messageOnly: false },
    { archived: true, messageOnly: false },
    { archived: true, messageOnly: true },
  ])(
    "does not open a set-aside bot's result (archived=$archived, message only=$messageOnly)",
    async ({ archived, messageOnly }) => {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      if (archived) {
        const { chats } = handle.store.getState();
        const bot = chats.byId[BOT_ID];
        act(() => {
          handle.store.setState({
            chats: {
              ...chats,
              byId: { ...chats.byId, [BOT_ID]: { ...bot, archivedAt: 9 } },
            },
          });
          useLeftPanelStore
            .getState()
            .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
        });
        onTestFinished(() => {
          useLeftPanelStore
            .getState()
            .setChatArchiveVisibility(
              EPIC_ID,
              CHAT_ARCHIVE_VISIBILITY.Unarchived,
            );
        });
      }
      act(() => {
        useTaskPanelStore.getState().setShowWorkers(tabId, archived);
        if (messageOnly)
          useLeftPanelStore
            .getState()
            .setChatArchiveVisibility(
              EPIC_ID,
              CHAT_ARCHIVE_VISIBILITY.Unarchived,
            );
        setAsideBot();
      });
      onTestFinished(() =>
        useTaskPanelStore.getState().setShowWorkers(tabId, false),
      );
      if (messageOnly)
        setMessageMatches([messageMatch(BOT_ID, "user", "matched passage")]);
      render(<SearchPanel />);
      await enterQuery(user, messageOnly ? "matched passage" : "Needle");
      if (messageOnly)
        await screen.findByTestId("task-panel-bots-search-message");
      const row = resultNamed(/Needle helper/);
      expect((row as HTMLButtonElement).disabled).toBe(true);
      expect(within(row).getByText("Couldn't be updated")).toBeTruthy();
      moveRow(EPIC_ID, BOT_ID);
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Moving",
      );
      expect(within(row).queryByText("Couldn't be updated")).toBeNull();
      expect((row as HTMLButtonElement).disabled).toBe(true);
      await user.click(row);
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      expect(
        Object.values(canvas?.tilesByInstanceId ?? {}).some(
          (tile) => tile?.id === BOT_ID,
        ),
      ).toBe(false);
    },
  );

  it("hands focus to the nearest result that opens when the focused one stops opening with workers off", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(BOT_ID, "user", "shared passage"),
      messageMatch(THREAD_ID, "user", "shared passage"),
    ]);
    render(<SearchPanel />);
    await enterQuery(user, "shared passage");
    await waitFor(() => {
      expect(
        screen.getAllByTestId("task-panel-bots-search-message"),
      ).toHaveLength(2);
    });
    const held = resultNamed(/^Bot:\s*Needle helper$/);
    act(() => held.focus());
    expect(document.activeElement).toBe(held);

    act(() => setAsideBot());

    expect(held.hasAttribute("disabled")).toBe(true);
    expect(document.activeElement).toBe(
      resultNamed(/^Thread of Needle helper:\s*Zeta review$/),
    );
  });

  it("keeps the newer query's answer when an older one resolves later", async () => {
    const user = userEvent.setup();
    let resolveOlder: (response: ChatSearchResponse) => void = () => undefined;
    panel.searchHandler = (params) =>
      params.query === "pas"
        ? new Promise<ChatSearchResponse>((resolve) => {
            resolveOlder = resolve;
          })
        : answer([messageMatch(BOT_ID, "user", "newer passage")]);
    render(<SearchPanel />);
    await user.type(searchInput(), "pas");
    await waitFor(() => {
      expect(requests.some(({ query }) => query === "pas")).toBe(true);
    });
    await user.type(searchInput(), "s");
    await answeredQuery("pass");
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("newer passage");
    resolveOlder(answer([messageMatch(BOT_ID, "user", "older passage")]));
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(
      screen.getByTestId("task-panel-bots-search-message").textContent,
    ).toContain("newer passage");
  });

  it("searches recorded computers even when the task session is on the pool", async () => {
    const user = userEvent.setup();
    panel.sessionHostId = POOL_HOST_ID;
    setMessageMatches([messageMatch(BOT_ID, "user", "needle")]);
    render(<SearchPanel />);
    await enterQuery(user, "needle");
    await screen.findByTestId("task-panel-bots-search-message");
    expect(requests).toHaveLength(1);
  });

  it("shows unsupported message search when the host refuses the request", async () => {
    const user = userEvent.setup();
    panel.searchHandler = () => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "chat.search is not served",
        requestId: "task-bots-search",
        method: "chat.search",
        fatalDetails: null,
      });
    };
    render(<SearchPanel />);
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-unsupported"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
  });

  it("says no messages match when the answer holds only known workers", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(AGENT_ID, "assistant", "the matching passage"),
    ]);
    render(<SearchPanel />);
    await enterQuery(user, "passage");
    await screen.findByText("…and no messages match.");
    const empty = within(screen.getByTestId("task-panel-bots-search-empty"));
    expect(
      empty.getByText("No bots or threads match your search."),
    ).toBeTruthy();
    expect(empty.getByText("…and no messages match.")).toBeTruthy();
  });

  it("hands the query to the all-tasks search from the empty state", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "absent");
    const empty = within(
      await screen.findByTestId("task-panel-bots-search-empty"),
    );
    await user.click(empty.getByRole("button", { name: /^All tasks/ }));
    const search = useChatSearchStore.getState();
    expect(search.open).toBe(true);
    expect(search.scope).toBe("all-accessible-tasks");
    expect(search.initialQuery).toBe("absent");
  });

  it("parks a message jump under the owner host of a bot on another computer", async () => {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    act(() => {
      handle.store.setState({
        chats: {
          byId: {
            ...chats.byId,
            [FARAWAY_ID]: chatProjection(FARAWAY_ID, {
              title: "Faraway helper",
              userId: OWNER_ID,
              hostId: OTHER_HOST_ID,
              chatKind: "bot",
            }),
          },
          allIds: [...chats.allIds, FARAWAY_ID],
        },
      });
    });
    secondSearch.mockReturnValue(
      answer([messageMatch(FARAWAY_ID, "user", "the matching passage")]),
    );
    render(<SearchPanel />);
    await user.type(searchInput(), "passage");
    await user.click(
      await screen.findByTestId("task-panel-bots-search-message"),
    );
    expect(secondSearch).toHaveBeenCalledWith(
      expect.objectContaining({ query: "passage" }),
    );
    expect(postedJumpForChat(FARAWAY_ID, OTHER_HOST_ID)?.target).toEqual({
      kind: "message",
      messageId: `${FARAWAY_ID}-message`,
    });
    expect(postedJumpForChat(FARAWAY_ID, HOST_ID)).toBeUndefined();
  });

  it("reads each result with its kind before its title", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "e");
    const results = within(
      await screen.findByRole("region", { name: "Results" }),
    );
    expect(
      results.getByRole("button", { name: /^Bot:\s*Needle helper$/ }),
    ).toBeTruthy();
    expect(
      results.getByRole("button", {
        name: /^Thread of Needle helper:\s*Zeta review$/,
      }),
    ).toBeTruthy();
    expect(results.queryByRole("button", { name: /Worker/ })).toBeNull();
  });

  it("leads a thread result with the thread glyph", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "e");
    const results = within(
      await screen.findByRole("region", { name: "Results" }),
    );
    const thread = results.getByRole("button", {
      name: /^Thread of Needle helper:\s*Zeta review$/,
    });
    expect(thread.querySelector(".lucide-thread-spool")).not.toBeNull();
    expect(thread.querySelector(".lucide-bot-message-square")).toBeNull();
  });

  it.each([
    { kind: "bot" as const, showArchived: false },
    { kind: "bot" as const, showArchived: true },
    { kind: "thread" as const, showArchived: false },
    { kind: "thread" as const, showArchived: true },
  ])(
    "opens an archived $kind title on its host with Show archived=$showArchived",
    async ({ kind, showArchived }) => {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const { chats } = handle.store.getState();
      const root = chatProjection(`search-open-${kind}`, {
        title: `Saffron archived ${kind}`,
        userId: OWNER_ID,
        hostId: OTHER_HOST_ID,
        chatKind: kind,
        ...(kind === "thread" ? { threadOf: BOT_ID, firstMessageAt: 1 } : {}),
        archivedAt: 9,
      });
      const worker = chatProjection(`search-open-worker-${kind}`, {
        title: "Saffron active worker",
        userId: OWNER_ID,
        hostId: OTHER_HOST_ID,
        parentId: root.id,
        chatKind: "agent",
      });
      const mobileTarget = { tabId, slot: "secondary" } as const;
      onTestFinished(() => {
        useTaskPanelStore.getState().setShowWorkers(tabId, false);
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(
            EPIC_ID,
            CHAT_ARCHIVE_VISIBILITY.Unarchived,
          );
        __resetAgentActivityStoreForTests();
      });
      act(() => {
        handle.store.setState({
          chats: {
            byId: {
              ...chats.byId,
              [root.id]: root,
              [worker.id]: worker,
            },
            allIds: [...chats.allIds, root.id, worker.id],
          },
        });
        useTaskPanelStore.getState().setShowWorkers(tabId, true);
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(
            EPIC_ID,
            showArchived
              ? CHAT_ARCHIVE_VISIBILITY.All
              : CHAT_ARCHIVE_VISIBILITY.Unarchived,
          );
        __setHostAgentActivityStateForTests(
          OTHER_HOST_ID,
          {
            [EPIC_ID]: {
              working: [worker.id],
              turn: [worker.id],
              awaitingReplies: [],
            },
          },
          "local",
          null,
        );
      });

      render(
        <MobileTileOpenTargetContext.Provider value={mobileTarget}>
          <SearchPanel />
        </MobileTileOpenTargetContext.Provider>,
      );
      await user.type(searchInput(), root.title);
      await user.click(
        resultNamed(
          new RegExp(`${kind === "bot" ? "Bot" : "Thread"}:\\s*${root.title}`),
        ),
      );

      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      expect(
        Object.values(canvas?.tilesByInstanceId ?? {}).some(
          (tile) => tile?.id === root.id && tile.hostId === OTHER_HOST_ID,
        ),
      ).toBe(true);
    },
  );

  describe("the other chats' region", () => {
    const LONE_BOT = "task-search-lone-bot";
    const LONE_THREAD = "task-search-lone-thread";
    const LONE_AGENT = "task-search-lone-agent";
    const ART_CHAT = "task-search-art-chat";
    const FAR_AGENT = "task-search-far-agent";

    /** An archived bot and thread, a worker, an artifact's chat, each hit by a message. */
    async function otherChatResults(): Promise<HTMLElement | null> {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const { chats } = handle.store.getState();
      const added = [
        chatProjection(LONE_BOT, {
          title: "Lone bot",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
          archivedAt: 9,
        }),
        chatProjection(LONE_THREAD, {
          title: "Lone thread",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "thread",
          threadOf: BOT_ID,
          archivedAt: 9,
        }),
        chatProjection(LONE_AGENT, {
          title: "Lone agent",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "agent",
          parentId: BOT_ID,
          archivedAt: 9,
        }),
        chatProjection(ART_CHAT, {
          title: "Artifact chat",
          userId: OWNER_ID,
          hostId: HOST_ID,
          parentId: "art-1",
          parentKind: "artifact",
        }),
        chatProjection(FAR_AGENT, {
          title: "Far agent",
          userId: OWNER_ID,
          hostId: OTHER_HOST_ID,
          parentId: BOT_ID,
          parentKind: "chat",
          archivedAt: 9,
        }),
      ];
      act(() => {
        handle.store.setState({
          chats: {
            byId: {
              ...chats.byId,
              ...Object.fromEntries(added.map((row) => [row.id, row])),
            },
            allIds: [...chats.allIds, ...added.map((row) => row.id)],
          },
        });
      });
      const hit = (row: (typeof added)[number]): ChatSearchMessageMatch => ({
        ...messageMatch(row.id, "assistant", "the matching passage"),
        title: row.title,
      });
      setMessageMatches(added.map(hit));
      render(<SearchPanel />);
      await user.type(searchInput(), "passage");
      await screen.findAllByTestId("task-panel-bots-search-message");
      return screen.queryByRole("region", {
        name: "Other bots and threads in this task",
      });
    }

    function row(region: HTMLElement, title: string): HTMLElement {
      return within(region).getByRole("button", { name: new RegExp(title) });
    }

    it("lists an archived bot and an archived thread hit by a message, and only them", async () => {
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      expect(
        within(region)
          .getAllByTestId("task-panel-bots-search-result")
          .map((result) => result.textContent),
      ).toEqual([
        expect.stringContaining("Lone bot"),
        expect.stringContaining("Lone thread"),
      ]);
      expect(screen.queryByRole("region", { name: "Results" })).toBeNull();
      for (const name of ["Bot:Lone bot", "Thread:Lone thread"]) {
        expect(
          within(region).getByRole("button", { name, description: "" })
            .localName,
        ).toBe("button");
      }
      expect(screen.queryByText(/Lone agent|Far agent/)).toBeNull();
      expect(screen.queryByText(/Artifact chat/)).toBeNull();
    });

    it("leads an archived thread with the thread mark", async () => {
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      expect(
        row(region, "Lone thread").querySelector('[data-testid="thread-mark"]'),
      ).not.toBeNull();
    });

    it("jumps in the archived thread already open on the session host", async () => {
      const user = userEvent.setup();
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      const canvas = useEpicCanvasStore.getState();
      const tabId = canvas.resolveTargetTabForEpic(EPIC_ID, undefined);
      canvas.openTileInTab(tabId, {
        type: "chat",
        id: LONE_THREAD,
        instanceId: LONE_THREAD,
        name: "Lone thread",
        hostId: HOST_ID,
      });

      await user.click(row(region, "Lone thread"));

      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[LONE_THREAD]
          ?.target,
      ).toEqual({
        kind: "message",
        messageId: `${LONE_THREAD}-message`,
      });
    });
  });

  describe("a nested chat with no stated kind", () => {
    const ARCHIVED_BOT = "task-search-archived-bot";

    /**
     * Two chats with no stated kind and two workers, all matching one query:
     * one of each under a listed bot, one of each under an archived bot.
     */
    async function searchNestedChats(): Promise<void> {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const { chats } = handle.store.getState();
      const nested = (
        id: string,
        title: string,
        parentId: string,
        chatKind: "agent" | undefined,
      ) =>
        chatProjection(id, {
          title,
          userId: OWNER_ID,
          hostId: HOST_ID,
          parentId,
          chatKind,
        });
      const added = [
        chatProjection(ARCHIVED_BOT, {
          title: "Archived lead",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
          archivedAt: 9,
        }),
        nested("unstated-listed", "Quasar notes", BOT_ID, undefined),
        nested("worker-listed", "Quasar build", BOT_ID, "agent"),
        nested("unstated-unlisted", "Quasar draft", ARCHIVED_BOT, undefined),
        nested("worker-unlisted", "Quasar probe", ARCHIVED_BOT, "agent"),
      ];
      act(() => {
        handle.store.setState({
          chats: {
            byId: {
              ...chats.byId,
              ...Object.fromEntries(added.map((row) => [row.id, row])),
            },
            allIds: [...chats.allIds, ...added.map((row) => row.id)],
          },
        });
      });
      render(<SearchPanel />);
      await user.type(searchInput(), "Quasar");
      await screen.findByRole("region", { name: "Results" });
    }

    function group(name: string) {
      return within(screen.getByRole("region", { name }));
    }

    it("is called a chat of its bot under Results", async () => {
      await searchNestedChats();

      expect(
        group("Results").getByRole("button", {
          name: /^Chat of Needle helper:\s*Quasar notes/,
        }),
      ).toBeTruthy();
    });

    it("is called a chat under the other chats", async () => {
      await searchNestedChats();

      expect(
        group("Other bots and threads in this task").getByRole("button", {
          name: /^Chat:\s*Quasar draft$/,
        }),
      ).toBeTruthy();
    });

    it("shows its bot beside the word chat once it is open", async () => {
      // Open to this window, so its row names its bot rather than saying it
      // is not ready.
      noteChatCreatedHere("unstated-listed");
      onTestFinished(() => {
        forgetChatCreatedHere("unstated-listed");
      });
      await searchNestedChats();

      expect(group("Results").getByText("Chat · Needle helper")).toBeTruthy();
      expect(screen.queryByText(/Worker/)).toBeNull();
    });

    it("is found where a worker is not", async () => {
      await searchNestedChats();

      expect(
        screen.getAllByTestId("task-panel-bots-search-result"),
      ).toHaveLength(2);
      expect(screen.queryByText(/Quasar (build|probe)/)).toBeNull();
    });
  });

  it("clears the query on a sidebar reveal request so the bot's row is back", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "Needle");
    await screen.findByTestId("task-panel-bots-search-result");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
      requestPanelChatReveal(tabId, BOT_ID);
    });
    expect(searchInput().value).toBe("Needle");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
      requestPanelChatReveal(tabId, BOT_ID);
    });
    expect(searchInput().value).toBe("");
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );
  });

  it("reveals the task's own flat bot when a teammate's bot has the same id", () => {
    panel.teammates = teammateTaskBots(
      [teammateRow(BOT_ID, { chatKind: "bot" })],
      new Set(),
    );
    render(<SearchPanel />);
    const own = screen.getByTestId("task-panel-bot-row");
    const teammate = screen.getByTestId("task-panel-teammate-bot-row");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    act(() => {
      const chat = chatRow(handle.store.getState().chats.byId, BOT_ID);
      revealChatInTaskPanel(handle, tabId, {
        kind: "chat",
        id: BOT_ID,
        hostId: chat?.hostId ?? handle.hostId,
        userId: chat?.userId ?? null,
        published: false,
      });
    });
    expect(own.getAttribute("data-sidebar-reveal-highlighted")).toBe("true");
    expect(teammate.getAttribute("data-sidebar-reveal-highlighted")).toBeNull();
  });
});

describe("TaskPanelBotsTab task search over a teammate's bots", () => {
  const NOTICE =
    "This chat is Dana's and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.";

  async function searchFor(text: string): Promise<HTMLElement> {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), text);
    return screen.findByTestId("task-panel-bots-search-result");
  }

  it("marks a teammate's not-updated bot Not updated yet, and says the notice once, with the collaborator's name, as the tooltip on focus", async () => {
    panel.teammates = teammateTaskBots(
      [teammateRow("their-unlabelled", {})],
      new Set(),
    );

    const result = await searchFor("their-unlabelled");

    expect(
      within(result).getByTestId("task-panel-not-updated").textContent,
    ).toBe("Not updated yet");
    expect(within(result).queryByText(NOTICE)).toBeNull();
    act(() => {
      within(result).getByRole("button").focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toContain(NOTICE);
  });

  it("keeps the notice for a screen reader in the result where tooltips are off", async () => {
    panel.teammates = teammateTaskBots(
      [teammateRow("their-unlabelled", {})],
      new Set(),
    );
    panel.tooltipsSuppressed = true;

    const result = await searchFor("their-unlabelled");

    expect(within(result).getByText(NOTICE).className).toContain("sr-only");
  });

  it("shows the whole notice visibly under the mark in the phone drawer", async () => {
    panel.teammates = teammateTaskBots(
      [teammateRow("their-unlabelled", {})],
      new Set(),
    );
    panel.inDrawer = true;

    const result = await searchFor("their-unlabelled");

    expect(within(result).getByText("Not updated yet")).toBeTruthy();
    const notice = within(result).getByText(NOTICE);
    expect(notice.className).not.toContain("sr-only");
  });

  it("keeps a labelled teammate bot's line and gives it no mark", async () => {
    panel.teammates = teammateTaskBots(
      [teammateRow("their-labelled", { chatKind: "bot" })],
      new Set(),
    );

    const result = await searchFor("their-labelled");

    expect(within(result).getByText("Dana's bot · Read-only")).toBeTruthy();
    expect(within(result).queryByTestId("task-panel-not-updated")).toBeNull();
    moveRow(EPIC_ID, "their-labelled");
    expect(within(result).getByTestId("bot-activity-word").textContent).toBe(
      "Moving",
    );
    expect(within(result).queryByText("Dana's bot · Read-only")).toBeNull();
  });
});

describe("TaskPanelBotsTab a working bot's state line", () => {
  function WorkingPanel(props: { readonly activeWorkers: number }): ReactNode {
    const bots = useOpenTaskBots(EPIC_ID);
    const working: TaskBotState = {
      activity: "working",
      needsYou: null,
      failed: false,
      ownFailed: false,
      activeWorkers: props.activeWorkers,
    };
    return (
      <TaskPanelBotsTab
        epicId={EPIC_ID}
        tabId={tabId}
        sessionHostId={panel.sessionHostId}
        bots={bots.map((bot) => ({ ...bot, state: working }))}
        frontBotId={null}
      />
    );
  }

  it.each([0, 2])(
    "with %s workers, says Working with no count and no button of its own",
    (activeWorkers) => {
      render(<WorkingPanel activeWorkers={activeWorkers} />, {
        wrapper: Providers,
      });
      const row = screen.getAllByTestId("task-panel-bot-row")[0];
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(row.textContent).not.toMatch(/worker/i);
      expect(
        within(row).queryByRole("button", { name: /workers|open bot/i }),
      ).toBeNull();
    },
  );
});

describe("one-view search refreshes", () => {
  it("keeps the focused worker title and archived root section through every unrelated rename commit", async () => {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const root = handle.store.getState().chats.byId[BOT_ID];
    const unrelated = chatProjection("unrelated-search-chat", {
      title: "Unrelated chat",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    });
    const observations: boolean[] = [];
    let held: HTMLElement | null = null;
    onTestFinished(() => {
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
      __resetAgentActivityStoreForTests();
    });
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [BOT_ID]: {
              ...root,
              title: "Omega archived helper",
              archivedAt: 9,
            },
            [unrelated.id]: unrelated,
          },
          allIds: [...state.chats.allIds, unrelated.id],
        },
      }));
      useTaskPanelStore.getState().setShowWorkers(tabId, true);
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [AGENT_ID],
            turn: [AGENT_ID],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });
    render(
      <Profiler
        id="worker-search-refresh"
        onRender={() => {
          if (held === null) return;
          const results = screen.queryByRole("region", { name: "Results" });
          const rootInResults =
            results === null
              ? null
              : within(results).queryByRole("button", {
                  name: /^Bot:\s*Omega archived helper$/,
                });
          observations.push(
            held.isConnected &&
              document.activeElement === held &&
              screen.queryByRole("button", {
                name: /^Worker of Omega archived helper:\s*Omega runner$/,
              }) === held &&
              rootInResults !== null,
          );
        }}
      >
        <SearchPanel />
      </Profiler>,
    );
    await user.type(searchInput(), "Omega");
    await within(screen.getByRole("region", { name: "Results" })).findByRole(
      "button",
      { name: /^Bot:\s*Omega archived helper$/ },
    );
    held = resultNamed(/^Worker of Omega archived helper:\s*Omega runner$/);
    held.focus();
    expect(document.activeElement).toBe(held);

    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [unrelated.id]: {
              ...state.chats.byId[unrelated.id],
              title: "Renamed",
            },
          },
        },
      }));
    });

    expect(observations.length).toBeGreaterThan(0);
    expect(observations.every(Boolean)).toBe(true);
  });

  it("builds a fresh worker index across list and viewer scopes", async () => {
    const user = userEvent.setup();
    const indexWorkers = vi.spyOn(workerIndexModule, "indexWorkers");
    onTestFinished(() => {
      indexWorkers.mockRestore();
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
      __resetAgentActivityStoreForTests();
    });
    act(() => {
      useTaskPanelStore.getState().setShowWorkers(tabId, true);
      __setHostAgentActivityStateForTests(
        HOST_ID,
        {
          [EPIC_ID]: {
            working: [AGENT_ID],
            turn: [AGENT_ID],
            awaitingReplies: [],
          },
        },
        "local",
        null,
      );
    });
    render(<SearchPanel />);

    const beforeSearch = indexWorkers.mock.calls.length;
    await user.type(searchInput(), "Omega");
    expect(
      await screen.findByRole("button", {
        name: /^Worker of Needle helper:\s*Omega runner$/,
      }),
    ).toBeTruthy();
    expect(
      indexWorkers.mock.calls
        .slice(beforeSearch)
        .some(([, , previous]) => previous === null),
    ).toBe(true);

    const beforeViewer = indexWorkers.mock.calls.length;
    act(() =>
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "other-viewer", username: "other-viewer" },
      }),
    );
    await waitFor(() => {
      expect(
        indexWorkers.mock.calls
          .slice(beforeViewer)
          .some(([, , previous]) => previous === null),
      ).toBe(true);
    });
  });

  async function queueArchivedTitle(showArchived: boolean) {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const root = handle.store.getState().chats.byId[BOT_ID];
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: { ...state.chats.byId, [BOT_ID]: { ...root, archivedAt: 9 } },
        },
      }));
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(
          EPIC_ID,
          showArchived
            ? CHAT_ARCHIVE_VISIBILITY.All
            : CHAT_ARCHIVE_VISIBILITY.Unarchived,
        );
    });
    setMessageMatches([]);
    onTestFinished(() => {
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
    });
    render(<SearchPanel />);
    fireEvent.change(searchInput(), { target: { value: "Needle" } });
    await screen.findByRole("button", { name: /^Bot:\s*Needle helper$/ });
    await answeredQuery("Needle");
    const oldResult = resultNamed(/^Bot:\s*Needle helper$/);
    oldResult.focus();
    act(() => deferredSearch.setHeldQuery("Needle"));
    act(() => debouncedSearch.setHeldQuery("Needle"));

    fireEvent.change(searchInput(), { target: { value: "Needle helper" } });
    await user.keyboard("{Enter}");
    expect(openedBots()).toHaveLength(0);
  }

  function openedBots() {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    return Object.values(canvas?.tilesByInstanceId ?? {}).filter(
      (tile) => tile?.id === BOT_ID,
    );
  }

  function releaseTitle() {
    deferredSearch.setHeldQuery("Needle helper");
    debouncedSearch.setHeldQuery("Needle helper");
  }

  it("drops a held Enter when a live null-host bot gains the explicit session host", async () => {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const bot = handle.store.getState().chats.byId[BOT_ID];
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: { ...state.chats.byId, [BOT_ID]: { ...bot, hostId: null } },
        },
      }));
    });
    setMessageMatches([]);
    render(<SearchPanel />);
    fireEvent.change(searchInput(), { target: { value: "Needle" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("Needle");
    resultNamed(/Needle helper/).focus();
    act(() => {
      deferredSearch.setHeldQuery("Needle");
      debouncedSearch.setHeldQuery("Needle");
    });

    fireEvent.change(searchInput(), { target: { value: "Needle helper" } });
    await user.keyboard("{Enter}");
    expect(openedBots()).toHaveLength(0);
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: { ...state.chats.byId, [BOT_ID]: { ...bot, hostId: HOST_ID } },
        },
      }));
      releaseTitle();
    });

    await answeredQuery("Needle helper");
    await screen.findByRole("button", { name: /Needle helper/ });
    expect(openedBots()).toHaveLength(0);
  });

  it("replays Enter for an archived title after enabling workers", async () => {
    await queueArchivedTitle(true);
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    act(releaseTitle);
    await answeredQuery("Needle helper");
    await waitFor(() => expect(openedBots()).toHaveLength(1));
  });

  it("drops a held Enter when the last failure keeping the title clears with the query release", async () => {
    const failures = create(
      () => new Map([[chatFailureKey(HOST_ID, AGENT_ID), true]]),
    );
    const reader = vi
      .spyOn(taskBots, "useTaskChatFailures")
      .mockImplementation(() => failures());
    onTestFinished(() => {
      reader.mockRestore();
    });
    useTaskPanelStore.getState().setShowWorkers(tabId, true);
    await queueArchivedTitle(false);

    act(() => {
      releaseTitle();
      failures.setState(new Map(), true);
    });

    await answeredQuery("Needle helper");
    await screen.findByTestId("task-panel-bots-search-empty");
    expect(openedBots()).toHaveLength(0);
  });
});
