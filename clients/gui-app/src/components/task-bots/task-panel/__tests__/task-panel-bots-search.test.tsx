import {
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  THREAD_ID,
  AGENT_ID,
  STRAY_ID,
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
import type { ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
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
import {
  chatProjection,
  holdChatRecordRefs,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { requestPanelChatReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { chatRow } from "../../chat-rows";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { teammateTaskBots } from "../teammate-task-chats";
import { useOpenTaskBots } from "../use-task-bots";
import type { TaskBotState } from "../task-bots-model";

/** The ids the task's computer says its chats carried on under; `null` asks it. */
const publicationTargets = vi.hoisted<{
  current: {
    redirected: Array<{ chatId: string; publicationChatId: string }>;
  } | null;
}>(() => ({ current: null }));
vi.mock(
  "@/hooks/chats/use-chat-publication-targets",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/chats/use-chat-publication-targets")
      >();
    return {
      ...actual,
      useChatPublicationTargets: (
        args: Parameters<typeof actual.useChatPublicationTargets>[0],
      ) => {
        const asked = actual.useChatPublicationTargets(args);
        return publicationTargets.current === null
          ? asked
          : { ...asked, data: publicationTargets.current };
      },
    };
  },
);

afterEach(() => {
  act(() => deferredSearch.setHeldQuery(null));
  act(() => debouncedSearch.setHeldQuery(null));
});

const FARAWAY_ID = "task-search-faraway";
const OTHER_HOST_ID = "other-host";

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

const SHARED_ID = "task-search-shared";

type SharedKind = "bot" | "thread";

/** Adds the person's own bot or thread, on the other computer, to the task. */
function recordSharedChat(kind: SharedKind): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  const { chats } = handle.store.getState();
  act(() =>
    handle.store.setState({
      chats: {
        byId: {
          ...chats.byId,
          [SHARED_ID]: chatProjection(SHARED_ID, {
            title: "Shared helper",
            userId: OWNER_ID,
            hostId: OTHER_HOST_ID,
            chatKind: kind,
            ...(kind === "thread" ? { threadOf: BOT_ID } : {}),
          }),
        },
        allIds: [...chats.allIds, SHARED_ID],
      },
    }),
  );
}

/** Opens `tile` as its kind's pane holds it. */
function openInPaneOf(kind: SharedKind, tile: EpicCanvasTileRef): void {
  const store = useEpicCanvasStore.getState();
  if (kind === "bot") {
    store.openBotsPaneTileInTab(tabId, tile);
  } else {
    store.openSidePaneTileInTab(tabId, tile);
  }
}

/** A live tab of the shared chat's address, naming `ownerUserId`. */
function sharedAddressTab(ownerUserId: string | undefined): EpicCanvasTileRef {
  return {
    id: SHARED_ID,
    instanceId: "address-tab",
    type: "chat",
    name: "Address holder",
    hostId: OTHER_HOST_ID,
    ...(ownerUserId === undefined ? {} : { ownerUserId }),
  };
}

const FRONT_TAB: EpicCanvasTileRef = {
  id: BOT_ID,
  instanceId: "front-tab",
  type: "chat",
  name: "Needle helper",
  hostId: HOST_ID,
};

function paneOf(kind: SharedKind) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane = findPaneByRole(
    canvas?.root ?? null,
    kind === "bot" ? "bots" : "threads",
  );
  if (pane === null) throw new Error(`no pane for a ${kind}`);
  return pane;
}

function canvasTiles(): ReadonlyArray<EpicCanvasTileRef> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
    tile === undefined ? [] : [tile],
  );
}

function frontTileOf(kind: SharedKind): EpicCanvasTileRef | undefined {
  const { activeTabId } = paneOf(kind);
  return canvasTiles().find((tile) => tile.instanceId === activeTabId);
}

async function pressSharedRow(user: UserEvent): Promise<void> {
  await user.click(
    await screen.findByRole("button", { name: /Shared helper$/ }),
  );
}

describe("a search result whose chat another owner's tab holds the address of", () => {
  it.each([
    { kind: "bot", press: "row" },
    { kind: "bot", press: "message hit" },
    { kind: "thread", press: "row" },
    { kind: "thread", press: "message hit" },
  ] as const)(
    "opens the person's own $kind as its published copy from its $press, and leaves the other tab as it is",
    async ({ kind, press }) => {
      const user = userEvent.setup();
      recordSharedChat(kind);
      const theirs = sharedAddressTab("someone-else");
      openInPaneOf(kind, theirs);
      openInPaneOf(kind, FRONT_TAB);
      const paneId = paneOf(kind).id;
      // The app hands the panel the same computer its open task's store names,
      // and a thread's opener reads it from the store.
      const sessionHostId =
        __getOpenEpicRegistryForTests().peek(EPIC_ID)?.hostId ?? "";
      panel.sessionHostId = sessionHostId;
      recordNegotiatedHostManifest(sessionHostId, {
        "chat.search": { major: 1, minor: 0 },
      });
      render(<SearchPanel />);

      if (press === "message hit") {
        setMessageMatches([
          messageMatch(SHARED_ID, "user", "the matching passage"),
        ]);
        await user.type(searchInput(), "passage");
        await user.click(
          await screen.findByTestId("task-panel-bots-search-message"),
        );
      } else {
        await user.type(searchInput(), "Shared");
        await pressSharedRow(user);
      }

      expect(frontTileOf(kind)).toMatchObject({
        type: "published-chat",
        chatId: SHARED_ID,
        ownerUserId: OWNER_ID,
        ownerHostId: OTHER_HOST_ID,
        hostId: sessionHostId,
      });
      expect(paneOf(kind).id).toBe(paneId);
      expect(paneOf(kind).tabInstanceIds).toContain(theirs.instanceId);
      expect(
        canvasTiles().find((tile) => tile.instanceId === theirs.instanceId),
      ).toEqual(theirs);
      const jumps = useChatTranscriptJumpStore.getState().requestsByChatId;
      expect(
        jumps[chatTranscriptJumpKey(sessionHostId, SHARED_ID)]?.target,
      ).toEqual(
        press === "message hit"
          ? { kind: "message", messageId: `${SHARED_ID}-message` }
          : undefined,
      );
      expect(
        jumps[chatTranscriptJumpKey(OTHER_HOST_ID, SHARED_ID)],
      ).toBeUndefined();
    },
  );

  it.each([{ press: "row in the Bots tab" }, { press: "search result" }])(
    "opens the pressed thread's owner's copy from its $press, where the records name the other tab's owner too",
    async ({ press }) => {
      const user = userEvent.setup();
      recordSharedChat("thread");
      holdChatRecordRefs(EPIC_ID, SHARED_ID, OTHER_HOST_ID, ["someone-else"]);
      openInPaneOf("thread", sharedAddressTab("someone-else"));
      openInPaneOf("thread", FRONT_TAB);
      const theirs = canvasTiles().find(
        (tile) => tile.instanceId === "address-tab",
      );
      // Draws every thread row, whoever the viewer is.
      useTaskPanelStore.getState().setThreadFilter(tabId, "all");
      render(<SearchPanel />);
      if (press === "search result") {
        await user.type(searchInput(), "Shared");
        await pressSharedRow(user);
      } else {
        const row = screen
          .getAllByTestId("task-panel-thread-row")
          .find((element) => element.dataset.sidebarNodeId === SHARED_ID);
        if (row === undefined) throw new Error("no row for the shared thread");
        await user.click(row);
      }

      expect(frontTileOf("thread")).toMatchObject({
        type: "published-chat",
        chatId: SHARED_ID,
        ownerUserId: OWNER_ID,
        ownerHostId: OTHER_HOST_ID,
      });
      expect(
        canvasTiles().find((tile) => tile.instanceId === "address-tab"),
      ).toBe(theirs);
    },
  );

  it.each([
    { kind: "bot", press: "row in the Bots tab" },
    { kind: "bot", press: "search result" },
    { kind: "thread", press: "row in the Bots tab" },
    { kind: "thread", press: "search result" },
  ] as const)(
    "opens the copy under the second id a $kind carried on under, from its $press",
    async ({ kind, press }) => {
      onTestFinished(() => {
        publicationTargets.current = null;
      });
      publicationTargets.current = {
        redirected: [
          { chatId: SHARED_ID, publicationChatId: `${SHARED_ID}-carried-on` },
        ],
      };
      const user = userEvent.setup();
      recordSharedChat(kind);
      // Only a chat of the computer serving the task takes its redirect.
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      handleHostIds.set(handle, OTHER_HOST_ID);
      panel.sessionHostId = OTHER_HOST_ID;
      openInPaneOf(kind, sharedAddressTab("someone-else"));
      openInPaneOf(kind, FRONT_TAB);
      // Draws every thread row, whoever the viewer is.
      useTaskPanelStore.getState().setThreadFilter(tabId, "all");
      render(<SearchPanel />);

      if (press === "search result") {
        await user.type(searchInput(), "Shared");
        await pressSharedRow(user);
      } else {
        const row = screen
          .getAllByTestId(`task-panel-${kind}-row`)
          .find((element) => element.dataset.sidebarNodeId === SHARED_ID);
        if (row === undefined) throw new Error(`no row for the shared ${kind}`);
        await user.click(within(row).getByText("Shared helper"));
      }

      expect(frontTileOf(kind)).toMatchObject({
        type: "published-chat",
        chatId: `${SHARED_ID}-carried-on`,
        ownerUserId: OWNER_ID,
        ownerHostId: OTHER_HOST_ID,
      });
    },
  );

  it.each([
    { named: "no owner", ownerUserId: undefined },
    { named: "the person", ownerUserId: OWNER_ID },
  ])(
    "focuses the live tab that names $named, with no other owner's tab open",
    async ({ ownerUserId }) => {
      const user = userEvent.setup();
      recordSharedChat("bot");
      openInPaneOf("bot", sharedAddressTab(ownerUserId));
      openInPaneOf("bot", FRONT_TAB);
      render(<SearchPanel />);
      await user.type(searchInput(), "Shared");

      await pressSharedRow(user);

      expect(frontTileOf("bot")).toMatchObject({
        type: "chat",
        instanceId: "address-tab",
      });
      expect(canvasTiles()).toHaveLength(2);
    },
  );

  it("focuses the open copy on a second press, and opens no third tab", async () => {
    const user = userEvent.setup();
    recordSharedChat("bot");
    openInPaneOf("bot", sharedAddressTab("someone-else"));
    render(<SearchPanel />);
    await user.type(searchInput(), "Shared");
    await pressSharedRow(user);
    const copy = frontTileOf("bot");
    expect(copy).toMatchObject({ type: "published-chat" });
    act(() => openInPaneOf("bot", FRONT_TAB));
    expect(frontTileOf("bot")?.instanceId).toBe(FRONT_TAB.instanceId);

    await pressSharedRow(user);

    expect(frontTileOf("bot")?.instanceId).toBe(copy?.instanceId);
    expect(canvasTiles()).toHaveLength(3);
  });
});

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
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({ kind: "message", messageId: `${BOT_ID}-message` });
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
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({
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

    await user.click(lines[0]);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({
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
      "Host unavailable",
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
      "Host unavailable",
    );
    await answered(1);
    expect(requests.every(({ tiers }) => tiers !== null)).toBe(true);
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
    fireEvent.change(input, { target: { value: "no hit" } });
    const staleRow = resultNamed(/Needle helper/);
    expect(staleRow).toBeTruthy();
    // Queue the click while the visible rows and message request still belong
    // to A. Let deferred B commit while the debounced request remains A.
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
    fireEvent.change(input, { target: { value: "unmatched" } });
    const staleRow = resultNamed(/Needle helper/);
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
    fireEvent.change(input, { target: { value: "Needle" } });
    const staleRow = resultNamed(/Lone reply thread/);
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

  it("cancels a queued message row when Search all tasks opens", async () => {
    const user = userEvent.setup();
    let resolveFresh: (response: ChatSearchResponse) => void = () => undefined;
    panel.searchHandler = (params) =>
      params.query === "passage"
        ? answer([messageMatch(BOT_ID, "user", "the old passage")])
        : new Promise<ChatSearchResponse>((resolve) => {
            resolveFresh = resolve;
          });
    act(() => debouncedSearch.setHeldQuery("passage"));
    render(<SearchPanel />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "passage" } });
    await screen.findByRole("button", { name: /Needle helper/ });
    await answeredQuery("passage");

    act(() => deferredSearch.setHeldQuery("passage"));
    act(() => debouncedSearch.setHeldQuery("passage"));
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
    fireEvent.change(input, { target: { value: "unmatched" } });
    const selectedLine = screen.getByRole("button", { name: /^You,/ });
    await user.click(selectedLine);
    act(() => deferredSearch.setHeldQuery("unmatched"));
    act(() => debouncedSearch.setHeldQuery("unmatched"));
    await answeredQuery("unmatched");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^You,/ })).toBeNull();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toBeUndefined();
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
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, BOT_ID)
        ]?.target,
      ).toEqual({ kind: "message", messageId: typed.messageId });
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

  it("finds no worker by its title, though a bot and a thread by theirs", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await user.type(searchInput(), "Omega");
    await screen.findByTestId("task-panel-bots-search-empty");
    expect(screen.queryByRole("button", { name: /Omega runner/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Results" })).toBeNull();

    await user.clear(searchInput());
    await user.type(searchInput(), "Needle");
    expect(resultNamed(/^Bot:\s*Needle helper$/)).toBeTruthy();
    await user.clear(searchInput());
    await user.type(searchInput(), "Zeta");
    expect(
      resultNamed(/^Thread of Needle helper:\s*Zeta review$/),
    ).toBeTruthy();
  });

  it("finds no worker and no unknown chat by a message", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(AGENT_ID, "user", "the matching passage"),
      messageMatch(STRAY_ID, "user", "the matching passage"),
    ]);
    render(<SearchPanel />);
    await enterQuery(user, "passage");
    await screen.findByText("…and no messages match.");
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
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, LONE)
      ]?.target,
    ).toEqual({
      kind: "person-reply",
      messageId: `${LONE}-message`,
      snippet: "the release shipped",
      at: 0,
    });
  });

  it("does not open a set-aside bot's result", async () => {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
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
    });
    render(<SearchPanel />);
    await user.type(searchInput(), "Needle");
    const row = resultNamed(/Needle helper/);
    expect((row as HTMLButtonElement).disabled).toBe(true);
    await user.click(row);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(false);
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

  it("offers a computer when message search needs one", async () => {
    const user = userEvent.setup();
    panel.sessionHostId = POOL_HOST_ID;
    render(<SearchPanel />);
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-computer-needed"),
    ).toBeTruthy();
    expect(requests).toEqual([]);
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

  it("says no messages match when the answer holds only hits on chats the panel drops", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(AGENT_ID, "assistant", "the matching passage"),
      messageMatch(STRAY_ID, "assistant", "the matching passage"),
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
    setMessageMatches([
      messageMatch(FARAWAY_ID, "user", "the matching passage"),
    ]);
    render(<SearchPanel />);
    await user.type(searchInput(), "passage");
    await user.click(
      await screen.findByTestId("task-panel-bots-search-message"),
    );
    const parked = useChatTranscriptJumpStore.getState().requestsByChatId;
    expect(
      parked[chatTranscriptJumpKey(OTHER_HOST_ID, FARAWAY_ID)]?.target,
    ).toEqual({ kind: "message", messageId: `${FARAWAY_ID}-message` });
    expect(parked[chatTranscriptJumpKey(HOST_ID, FARAWAY_ID)]).toBeUndefined();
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

    it("opens an archived thread's message jump on the session host", async () => {
      const user = userEvent.setup();
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      await user.click(row(region, "Lone thread"));

      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, LONE_THREAD)
        ]?.target,
      ).toEqual({ kind: "message", messageId: `${LONE_THREAD}-message` });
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
