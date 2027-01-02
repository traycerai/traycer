import { postedJumpForChat } from "@/__tests__/posted-transcript-jump";
import {
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  AGENT_ID,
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
  setMessageMatches,
  answeredQuery,
  resultNamed,
  sidePaneChatIds,
} from "./task-panel-bots-search-fixture";
import { SearchPanel } from "./task-panel-bots-search-harness";
import { Profiler } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatSearchResponse } from "@traycer/protocol/host/chat-search/schemas";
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import * as workerIndexModule from "../worker-index";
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

async function answered(count: number): Promise<void> {
  await waitFor(() => {
    expect(requests).toHaveLength(count);
    expect(queryClient.isFetching()).toBe(0);
  });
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

  it("shows and announces the empty search as Show workers changes", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "absent");
    // The second line comes once the host has answered with nothing.
    await screen.findByText("…and no messages match.");
    const expectEmpty = (message: string) => {
      const empty = within(screen.getByTestId("task-panel-bots-search-empty"));
      expect(empty.getByText(message)).toBeTruthy();
      expect(
        screen.getByText(message, { selector: '[role="status"]' }),
      ).toBeTruthy();
      expect(empty.getByText("…and no messages match.")).toBeTruthy();
      expect(empty.getByRole("button", { name: /^All tasks/ })).toBeTruthy();
    };
    expectEmpty("No bots or threads match your search.");

    onTestFinished(() =>
      useTaskPanelStore.getState().setShowWorkers(tabId, false),
    );
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    expectEmpty("No bots, threads or workers match your search.");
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
