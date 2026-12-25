/**
 * The Bots panel's search where the host matches titles: what it asks, what it
 * draws and in what order, how it pages with the message search, how its
 * failures and its empty verdict read, and how a title the task does not hold
 * opens. Drawn through the real panel over a host that answers
 * `epic.listChatRecords` title searches and `chat.search`.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  rpcFailure,
  type PageReply,
} from "@/hooks/chats/__tests__/title-search-host-fixture";
import {
  createLookupHost,
  lookupRow,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { attachChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
  type ChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  THREAD_ID,
  enterQuery,
  messageMatch,
  panel,
  queryClient,
  requests,
  searchInput,
  tabId,
  titleRequests,
} from "./task-panel-bots-search-fixture";
import { SearchPanel } from "./task-panel-bots-search-harness";
import {
  ownRow,
  serveMessagePages,
  serveTitles,
  titlePage,
} from "./task-panel-bots-title-search-host";
import { holdReadWaits } from "./held-read-wait";
import {
  TEAM_ORPHAN,
  TEAM_PARENT,
  TEAM_RECORD_OWNER,
  teamOrphanTaskState,
} from "./team-orphan-fixture";
import { openTaskChatAs } from "../task-panel-open";
import { teammateTaskBots } from "../teammate-task-chats";

/** The cloud list the teammates come from: whether it has yet to answer. */
const cloudList = vi.hoisted(() => ({
  isPending: false,
  fetchStatus: "idle" as "idle" | "fetching",
}));

// The switch is a constant of the build; this file reads it both ways.
const listSwitch = vi.hoisted(() => ({ on: true }));
vi.mock("@/hooks/chats/unarchived-first-list-switch", () => ({
  get UNARCHIVED_FIRST_LIST_ENABLED() {
    return listSwitch.on;
  },
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => ({
    data: undefined,
    isPending: cloudList.isPending,
    fetchStatus: cloudList.fetchStatus,
  }),
}));

const FAILED = "Couldn’t search bot and thread names.";
const TOO_LONG = "Shorten your search to find bot and thread names.";
const MORE = "Show more matches";
const EMPTY = "task-panel-bots-search-empty";
const LOADING = "task-panel-bots-search-loading";
const ORIGIN_HOST = "origin-host";

let lookups: LookupHost;
let detach: () => void;

function handleOfTask() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  return handle;
}

beforeEach(() => {
  listSwitch.on = true;
  cloudList.isPending = false;
  cloudList.fetchStatus = "idle";
  signInLookupViewer(OWNER_ID);
  const handle = handleOfTask();
  handle.store.setState({
    requestedChatListCoverage: "unarchived",
    chatListCoverage: "unarchived",
    chatRecordListAuthoritative: true,
  });
  lookups = createLookupHost(17, OWNER_ID);
  lookups.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        ownerUserId: OWNER_ID,
        originHostId: ORIGIN_HOST,
        chatKind: "bot",
        title: `Read ${id}`,
      }),
    ),
    absent: [],
    notChat: [],
  });
  // Recorded after the lookup host, which records its own for this host.
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
    "epic.listChatRecords": { major: 1, minor: 17 },
  });
  detach = attachChatLookupTransport(handle.store, lookups.transport);
  // A failed page shows at once rather than after the retries' backoff.
  queryClient.setDefaultOptions({
    queries: { retry: false, retryDelay: 0 },
    mutations: { retry: false },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  detach();
  lookups.queryClient.clear();
  useAuthStore.getState().setSignedOut();
  useLeftPanelStore.setState({ chatArchiveVisibilityByEpicId: {} });
});

function serveListVersion(minor: number): void {
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
    "epic.listChatRecords": { major: 1, minor },
  });
  if (minor < 17) {
    handleOfTask().store.setState({
      requestedChatListCoverage: "whole",
      chatListCoverage: "whole",
    });
  }
}

function showArchive(visibility: ChatArchiveVisibility): void {
  useLeftPanelStore.getState().setChatArchiveVisibility(EPIC_ID, visibility);
}

function holdChat(chat: ChatProjection): void {
  const store = handleOfTask().store;
  const held = store.getState().chats;
  act(() => {
    store.setState({
      chats: {
        allIds: [...held.allIds, chat.id],
        byId: { ...held.byId, [chat.id]: chat },
      },
    });
  });
}

async function search(text: string) {
  const user = userEvent.setup();
  render(<SearchPanel />);
  await enterQuery(user, text);
  return user;
}

/** Each result's name as its button reads it, in the panel's order. */
function names(): string[] {
  return screen.queryAllByTestId("task-panel-bots-search-result").map((row) => {
    const name = row.querySelector("button span.truncate");
    return name === null ? "" : name.textContent;
  });
}

async function titlesAsked(count: number): Promise<void> {
  await waitFor(() => {
    expect(titleRequests).toHaveLength(count);
  });
}

async function messagesAsked(count: number): Promise<void> {
  await waitFor(() => {
    expect(requests).toHaveLength(count);
  });
}

/** Both first pages drawn: the first title row, the first message hit and the one row that pages. */
async function firstPages(): Promise<void> {
  await screen.findByTestId("task-panel-bots-search-message");
  await waitFor(() => {
    expect(names()).toContain("Bot: Needle a");
  });
  await screen.findByRole("button", { name: MORE });
}

function showMore(): HTMLButtonElement {
  const button = screen.getByRole("button", { name: MORE });
  if (!(button instanceof HTMLButtonElement)) throw new Error("not a button");
  return button;
}

function openedTiles(): Array<{ id: string; hostId: string | null }> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return tile === undefined ? [] : [{ id: tile.id, hostId: tile.hostId }];
    }),
  );
}

/** The chat id of every tile on every canvas. */
function tileIds(): string[] {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      canvas === undefined
        ? []
        : Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
            tile === undefined ? [] : [tile.id],
          ),
  );
}

function teammateChat(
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
    chatKind: "bot",
    ...extra,
  };
}

function ownHit(chatId: string, text: string): ChatSearchMessageMatch {
  return messageMatch(chatId, "assistant", text);
}

describe("what the panel asks the host for titles", () => {
  it.each([
    {
      visibility: CHAT_ARCHIVE_VISIBILITY.Unarchived,
      archived: ["exclude"],
    },
    {
      visibility: CHAT_ARCHIVE_VISIBILITY.Archived,
      archived: ["exclude", "only"],
    },
    {
      visibility: CHAT_ARCHIVE_VISIBILITY.All,
      archived: ["exclude", "only"],
    },
  ])(
    "asks bots and threads, 25 at a time, in the scopes the $visibility filter shows",
    async ({ visibility, archived }) => {
      showArchive(visibility);

      await search("needle");

      await titlesAsked(archived.length);
      expect(titleRequests.map((ask) => ask.archived)).toEqual(archived);
      for (const ask of titleRequests) {
        expect(ask.roles).toEqual(["bot", "thread"]);
        expect(ask.limit).toBe(25);
        expect(ask.text).toBe("needle");
      }
    },
  );

  it("lists no held title the host does not return", async () => {
    await search("needle");

    await titlesAsked(1);
    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });

  it("asks nothing and matches the held titles itself on a host without title search", async () => {
    serveListVersion(16);

    await search("needle");

    expect(await screen.findByText("Needle helper")).toBeTruthy();
    expect(titleRequests).toEqual([]);
  });
});

describe("the order of the matches", () => {
  it("keeps the host's order across held and unheld chats, in one Results section", async () => {
    holdChat(
      chatProjection("task-search-pineapple", {
        title: "Pineapple needle",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );
    serveTitles(
      [
        ownRow("unheld-first", "Needle unheld", {}),
        ownRow("task-search-pineapple", "Pineapple needle", {}),
        ownRow(BOT_ID, "Needle helper", {}),
      ],
      25,
    );

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual([
        "Bot: Needle unheld",
        "Bot: Pineapple needle",
        "Bot: Needle helper",
      ]);
    });
    expect(
      screen.queryByRole("region", {
        name: "Other bots and threads in this task",
      }),
    ).toBeNull();
    const region = screen.getByRole("region", { name: "Results" });
    expect(
      within(region).getAllByTestId("task-panel-bots-search-result"),
    ).toHaveLength(3);
  });

  it("lists unarchived matches before archived ones when archived chats show", async () => {
    showArchive(CHAT_ARCHIVE_VISIBILITY.All);
    serveTitles(
      [
        ownRow("old-one", "Needle archived", { archived: true, archivedAt: 3 }),
        ownRow("live-one", "Needle live", {}),
      ],
      25,
    );

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle live", "Bot: Needle archived"]);
    });
  });

  it("never draws the answer to text the person has typed past", async () => {
    const gate = Promise.withResolvers<PageReply>();
    const stale = ownRow("stale-one", "Needle stale", {});
    panel.titleHandler = (select) =>
      select.text === "needle" ? gate.promise : titlePage([], 25, select);
    const user = await search("needle");
    await titlesAsked(1);

    await user.type(screen.getByTestId("task-panel-bots-search-input"), "x");
    await titlesAsked(2);
    gate.resolve({ kind: "page", chats: [stale], next: null });
    await screen.findByTestId(EMPTY);

    expect(names()).toEqual([]);
  });
});

describe("a message hit and a title hit of one chat", () => {
  it("is one row carrying its message, with the chats that matched by message alone after the titles", async () => {
    serveTitles([ownRow(BOT_ID, "Needle helper", {})], 25);
    serveMessagePages([
      [ownHit(THREAD_ID, "thread words"), ownHit(BOT_ID, "bot words")],
    ]);

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual([
        "Bot: Needle helper",
        "Thread of Needle helper: Zeta review",
      ]);
    });
    expect(
      screen.getAllByTestId("task-panel-bots-search-message"),
    ).toHaveLength(2);
    const first = screen.getAllByTestId("task-panel-bots-search-result")[0];
    expect(
      within(first).getByTestId("task-panel-bots-search-message").textContent,
    ).toContain("bot words");
  });
});

describe("paging the titles and the messages together", () => {
  const THREE = [
    ownRow("page-a", "Needle a", {}),
    ownRow("page-b", "Needle b", {}),
    ownRow("page-c", "Needle c", {}),
  ];

  function threeMessagePages(): void {
    serveMessagePages([
      [ownHit(BOT_ID, "first")],
      [ownHit(THREAD_ID, "second")],
      [],
    ]);
  }

  it("moves each source on by one page for one press", async () => {
    serveTitles(THREE, 1);
    threeMessagePages();
    const user = await search("needle");
    await firstPages();

    await user.click(showMore());

    await titlesAsked(2);
    await messagesAsked(2);
    expect(titleRequests.map((ask) => ask.after)).toEqual([null, "o1"]);
    expect(requests.map((ask) => ask.cursor)).toEqual([null, "m1"]);
  });

  it.each([{ held: "titles" as const }, { held: "messages" as const }])(
    "is disabled while the $held page is on its way, and a second press asks nothing",
    async ({ held }) => {
      const gate = Promise.withResolvers<PageReply>();
      const messageGate = Promise.withResolvers<void>();
      serveTitles(THREE, 1);
      const base = panel.titleHandler;
      if (held === "titles") {
        panel.titleHandler = (select) =>
          select.after === null ? base(select) : gate.promise;
      }
      threeMessagePages();
      const pages = panel.searchHandler;
      if (held === "messages") {
        panel.searchHandler = async (params) => {
          if (params.messageCursor !== null) await messageGate.promise;
          return pages(params);
        };
      }
      const user = await search("needle");
      await firstPages();
      const titlesBefore = titleRequests.length;
      const messagesBefore = requests.length;

      await user.click(showMore());
      await waitFor(() => {
        expect(showMore().disabled).toBe(true);
      });
      await user.click(showMore());

      expect(titleRequests.length - titlesBefore).toBe(1);
      expect(requests.length - messagesBefore).toBe(1);
      gate.resolve({ kind: "page", chats: [], next: null });
      messageGate.resolve();
    },
  );

  it("shows a failed title page its own Retry, which asks the title page again and moves the messages on by nothing", async () => {
    serveTitles(THREE, 1);
    const base = panel.titleHandler;
    let failing = true;
    panel.titleHandler = (select) =>
      select.after !== null && failing
        ? Promise.reject(rpcFailure("RPC_ERROR"))
        : base(select);
    threeMessagePages();
    const user = await search("needle");
    await firstPages();
    await user.click(showMore());
    await screen.findByText(FAILED);
    const messagesBefore = requests.length;
    const titlesBefore = titleRequests.length;
    failing = false;

    await user.click(screen.getByRole("button", { name: "Retry" }));

    await titlesAsked(titlesBefore + 1);
    expect(titleRequests.at(-1)?.after).toBe("o1");
    expect(requests).toHaveLength(messagesBefore);
    await waitFor(() => {
      expect(screen.queryByText(FAILED)).toBeNull();
    });
  });

  it("keeps paging the messages while the title page keeps failing", async () => {
    serveTitles(THREE, 1);
    const base = panel.titleHandler;
    panel.titleHandler = (select) =>
      select.after !== null
        ? Promise.reject(rpcFailure("RPC_ERROR"))
        : base(select);
    threeMessagePages();
    const user = await search("needle");
    await firstPages();
    await user.click(showMore());
    await screen.findByText(FAILED);
    const titlesBefore = titleRequests.length;

    await user.click(showMore());

    await messagesAsked(3);
    expect(requests.map((ask) => ask.cursor)).toEqual([null, "m1", "m2"]);
    expect(titleRequests).toHaveLength(titlesBefore);
  });

  it("keeps paging the titles while the message page keeps failing, and its Retry asks only the messages", async () => {
    serveTitles([...THREE, ownRow("page-d", "Needle d", {})], 1);
    serveMessagePages([[ownHit(BOT_ID, "first")], []]);
    const base = panel.searchHandler;
    let failing = true;
    panel.searchHandler = (params) => {
      if (params.messageCursor !== null && failing) {
        throw rpcFailure("E_INVALID_ARGUMENT");
      }
      return base(params);
    };
    const user = await search("needle");
    await firstPages();
    await user.click(showMore());
    await screen.findByRole("button", { name: "Retry" });
    const messagesBefore = requests.length;

    await user.click(showMore());

    await titlesAsked(3);
    expect(requests).toHaveLength(messagesBefore);
    failing = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await messagesAsked(messagesBefore + 1);
    expect(titleRequests).toHaveLength(3);
    expect(titleRequests.map((ask) => ask.after)).toEqual([null, "o1", "o2"]);
  });

  it("keeps Show more matches on a page whose rows all filter away, and gives no empty verdict", async () => {
    // The host pages one row at a time, whatever the role: the first is a worker.
    panel.titleHandler = (select) =>
      titlePage(
        [
          ownRow("worker-row", "Needle worker", { chatKind: "agent" }),
          ownRow("late-one", "Needle late", {}),
        ],
        1,
        { ...select, roles: null },
      );
    const user = await search("needle");

    await screen.findByRole("button", { name: MORE });
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    expect(names()).toEqual([]);

    await user.click(showMore());

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle late"]);
    });
  });
});

describe("a title search that failed", () => {
  it("says so with Retry at the top, keeps the message hits openable, and gives no empty verdict", async () => {
    panel.titleHandler = () => Promise.reject(rpcFailure("FORBIDDEN"));
    serveMessagePages([[ownHit(BOT_ID, "bot words")]]);
    const user = await search("needle");

    await screen.findByText(FAILED);

    expect(screen.queryByTestId(EMPTY)).toBeNull();
    const hit = await screen.findByTestId("task-panel-bots-search-message");
    await user.click(hit);
    expect(openedTiles().some((tile) => tile.id === BOT_ID)).toBe(true);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("says so with Retry, not that nothing matches, when an empty answer cannot be read again", async () => {
    await search("needle");
    await screen.findByTestId(EMPTY);

    panel.titleHandler = () => Promise.reject(rpcFailure("RPC_ERROR"));
    await act(async () => {
      await queryClient.refetchQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("epic.listChatRecords"),
      });
    });

    await screen.findByText(FAILED);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });
});

describe("text too long to search for titles", () => {
  it("says to shorten it, asks the host for no title, and still searches the messages", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);

    await enterQuery(user, "a".repeat(513));

    expect(
      (await screen.findByTestId("task-panel-bots-search-too-long"))
        .textContent,
    ).toBe(TOO_LONG);
    await messagesAsked(1);
    expect(titleRequests).toEqual([]);
    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });
});

describe("the empty verdict", () => {
  /** Every request answered: nothing is left in flight. */
  async function answeredAll(): Promise<void> {
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
  }

  it("shows once both sources are done, with no page left and no failure", async () => {
    await search("needle");

    expect(await screen.findByTestId(EMPTY)).toBeTruthy();
  });

  it("is withheld while the titles have a page left", async () => {
    panel.titleHandler = (select) =>
      titlePage(
        [
          ownRow("worker-row", "Needle worker", { chatKind: "agent" }),
          ownRow("late-one", "Needle late", {}),
        ],
        1,
        { ...select, roles: null },
      );
    await search("needle");
    await screen.findByRole("button", { name: MORE });
    await answeredAll();

    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });

  it("is withheld when a message page failed", async () => {
    serveMessagePages([[], []]);
    const base = panel.searchHandler;
    panel.searchHandler = (params) => {
      if (params.messageCursor !== null) throw rpcFailure("E_INVALID_ARGUMENT");
      return base(params);
    };
    await search("needle");
    await titlesAsked(1);
    await screen.findByRole("button", { name: "Retry" });
    await answeredAll();

    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });

  it("is withheld when the title search failed", async () => {
    panel.titleHandler = () => Promise.reject(rpcFailure("FORBIDDEN"));
    await search("needle");

    await screen.findByText(FAILED);

    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });

  it("is withheld while the titles are still on their way", async () => {
    const gate = Promise.withResolvers<PageReply>();
    panel.titleHandler = () => gate.promise;
    await search("needle");
    await messagesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(1);
    });

    expect(screen.queryByTestId(EMPTY)).toBeNull();
    gate.resolve({ kind: "page", chats: [], next: null });
    expect(await screen.findByTestId(EMPTY)).toBeTruthy();
  });

  it("is withheld while the messages are still on their way", async () => {
    const gate = Promise.withResolvers<void>();
    const base = panel.searchHandler;
    panel.searchHandler = async (params) => {
      await gate.promise;
      return base(params);
    };
    await search("needle");
    await titlesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(1);
    });

    expect(screen.queryByTestId(EMPTY)).toBeNull();
    gate.resolve();
    expect(await screen.findByTestId(EMPTY)).toBeTruthy();
  });
});

describe("a teammate's bot found by title", () => {
  const ROW = ownRow("dana-bot", "Needle dana", {
    ownerUserId: "dana-user",
    originHostId: "dana-host",
    origin: "foreign",
  });

  it("appears when the cloud list arrives after the title answer, with no new title request", async () => {
    serveTitles([ROW], 25);
    const user = userEvent.setup();
    const view = render(<SearchPanel />);
    await enterQuery(user, "needle");
    await titlesAsked(1);
    await screen.findByTestId(EMPTY);

    panel.teammates = teammateTaskBots(
      [teammateChat("dana-bot", { title: "Needle dana" })],
      new Set(),
    );
    view.rerender(<SearchPanel />);

    expect(
      await screen.findByTestId("task-panel-bots-search-result"),
    ).toBeTruthy();
    expect(names()).toEqual(["Teammate's bot: Needle dana"]);
    expect(titleRequests).toHaveLength(1);
  });

  it("never shows for a cloud entry on another computer than the row's", async () => {
    serveTitles([ROW], 25);
    panel.teammates = teammateTaskBots(
      [
        teammateChat("dana-bot", {
          title: "Needle dana",
          ownerHostId: "another-host",
        }),
      ],
      new Set(),
    );

    await search("needle");

    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });

  it("opens the published entry the cloud list holds", async () => {
    serveTitles([ROW], 25);
    panel.teammates = teammateTaskBots(
      [teammateChat("dana-bot", { title: "Needle dana" })],
      new Set(),
    );
    const user = await search("needle");

    await user.click(
      await screen.findByRole("button", { name: /Needle dana/ }),
    );

    expect(openedTiles()).toEqual([
      {
        id: `published-chat:${EPIC_ID}:dana-user:dana-bot`,
        hostId: HOST_ID,
      },
    ]);
  });
});

describe("a bot of the person's own that the task does not hold", () => {
  it("is read by id and opens bound to the computer it is on, not the session host", async () => {
    serveTitles(
      [ownRow("far-bot", "Needle far", { originHostId: ORIGIN_HOST })],
      25,
    );
    const user = await search("needle");

    await user.click(await screen.findByRole("button", { name: /Needle far/ }));

    await waitFor(() => {
      expect(openedTiles()).toEqual([{ id: "far-bot", hostId: ORIGIN_HOST }]);
    });
    expect(lookups.requests).toEqual([["far-bot"]]);
  });

  it("opens nothing when the read brings another owner's chat under the id", async () => {
    lookups.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          ownerUserId: "someone-else",
          originHostId: ORIGIN_HOST,
          chatKind: "bot",
        }),
      ),
      absent: [],
      notChat: [],
    });
    serveTitles(
      [ownRow("far-bot", "Needle far", { originHostId: ORIGIN_HOST })],
      25,
    );
    const user = await search("needle");

    await user.click(await screen.findByRole("button", { name: /Needle far/ }));

    await waitFor(() => {
      expect(lookups.requests).toEqual([["far-bot"]]);
    });
    expect(openedTiles()).toEqual([]);
  });

  it("opens nothing for a chat the task holds under that id for another computer", () => {
    const opened = openTaskChatAs(
      EPIC_ID,
      { id: BOT_ID, hostId: ORIGIN_HOST, userId: OWNER_ID },
      null,
    );

    expect(opened).toBe(false);
    expect(openedTiles()).toEqual([]);
  });

  it("opens nothing for a chat the task holds under that id for another owner", () => {
    const opened = openTaskChatAs(
      EPIC_ID,
      { id: BOT_ID, hostId: HOST_ID, userId: "someone-else" },
      null,
    );

    expect(opened).toBe(false);
    expect(openedTiles()).toEqual([]);
  });
});

describe("a row naming a chat the task holds as another's", () => {
  it.each([
    { name: "owner", row: { ownerUserId: "someone-else" } },
    { name: "computer", row: { originHostId: ORIGIN_HOST } },
  ])("is left out when the $name differs", async ({ row }) => {
    serveTitles([ownRow(BOT_ID, "Needle helper", row)], 25);

    await search("needle");

    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });

  it("is left out when the held chat is being moved", async () => {
    holdChat(
      chatProjection("moving-bot", {
        title: "Needle moving",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
        pendingMove: true,
      }),
    );
    serveTitles([ownRow("moving-bot", "Needle moving", {})], 25);

    await search("needle");

    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });
});

describe("a teammate's row beside a held chat of the same id that is being moved", () => {
  it("shows the teammate's row", async () => {
    holdChat(
      chatProjection("moving-bot", {
        title: "Needle moving",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
        pendingMove: true,
      }),
    );
    serveTitles(
      [
        ownRow("moving-bot", "Needle dana", {
          ownerUserId: "dana-user",
          originHostId: "dana-host",
          origin: "foreign",
        }),
      ],
      25,
    );
    panel.teammates = teammateTaskBots(
      [teammateChat("moving-bot", { title: "Needle dana" })],
      new Set(),
    );

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Teammate's bot: Needle dana"]);
    });
  });
});

describe("an archived chat the task holds", () => {
  it("wears a mark of its own, as the tab it opens as does", async () => {
    holdChat(
      chatProjection("archived-bot", {
        title: "Needle archived",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
        archivedAt: 5,
      }),
    );
    showArchive(CHAT_ARCHIVE_VISIBILITY.All);
    serveTitles(
      [
        ownRow("archived-bot", "Needle archived", {
          archived: true,
          archivedAt: 5,
        }),
      ],
      25,
    );
    await search("needle");

    const button = await screen.findByRole("button", {
      name: /Needle archived/,
    });

    expect(button.querySelector("svg")).not.toBeNull();
  });
});

describe("an own row the task does not hold, where the task lists every chat", () => {
  it("is not drawn and gives no verdict until the task holds its chat, and then draws as the held row with no new title request", async () => {
    handleOfTask().store.setState({ chatListCoverage: "whole" });
    serveTitles([ownRow("far-bot", "Needle far", {})], 25);
    await search("n");
    await titlesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    expect(screen.getByTestId(LOADING)).toBeTruthy();
    expect(names()).toEqual([]);

    holdChat(
      chatProjection("far-bot", {
        title: "Needle far",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle far"]);
    });
    expect(titleRequests).toHaveLength(1);
  });
});

describe("an own row the task never comes to hold, where the task lists every chat", () => {
  const UNSHOWN = "Some matches couldn’t be shown.";
  const NONE = "No bots or threads match your search.";

  function serveFarBot(): void {
    handleOfTask().store.setState({ chatListCoverage: "whole" });
    serveTitles([ownRow("far-bot", "Needle far", {})], 25);
  }

  function holdFarBot(): void {
    holdChat(
      chatProjection("far-bot", {
        title: "Needle far",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );
  }

  it("is waited on for as long as a click waits for a chat's read, then says some matches could not be shown, never that none match", async () => {
    const endReadWait = holdReadWaits();
    serveFarBot();
    await search("n");
    await titlesAsked(1);
    await screen.findByTestId(LOADING);
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    await endReadWait();

    const empty = await screen.findByTestId(EMPTY);

    expect(within(empty).getByText(UNSHOWN)).toBeTruthy();
    expect(within(empty).queryByText(NONE)).toBeNull();
    expect(within(empty).queryByText("…and no messages match.")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(UNSHOWN);
    expect(screen.queryByTestId(LOADING)).toBeNull();
    expect(names()).toEqual([]);
  });

  it("leaves out the line about messages when the notice shows, though the messages matched nothing", async () => {
    const endReadWait = holdReadWaits();
    serveFarBot();
    await search("needle");

    await endReadWait();

    const empty = await screen.findByTestId(EMPTY);
    await waitFor(() => {
      expect(within(empty).getByText(UNSHOWN)).toBeTruthy();
    });

    expect(within(empty).queryByText("…and no messages match.")).toBeNull();
  });

  it("waits afresh for the same search typed again after the box was cleared", async () => {
    const endReadWait = holdReadWaits();
    serveFarBot();
    const user = await search("n");
    await endReadWait();
    await screen.findAllByText(UNSHOWN);

    await user.clear(searchInput());
    await enterQuery(user, "n");

    expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
    await screen.findByTestId(LOADING);
    expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
    await endReadWait();
    await screen.findAllByText(UNSHOWN);
  });

  it("draws the row and drops the notice when the task comes to hold the chat after the wait, with no new title request", async () => {
    const endReadWait = holdReadWaits();
    serveFarBot();
    await search("n");
    await endReadWait();
    await screen.findAllByText(UNSHOWN);

    holdFarBot();

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle far"]);
    });
    expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    expect(titleRequests).toHaveLength(1);
  });

  it("is retired at once, with its wait, when the chat is deleted, and the verdict says none match", async () => {
    serveFarBot();
    await search("n");
    await titlesAsked(1);
    await screen.findByTestId(LOADING);

    act(() => {
      handleOfTask().store.setState({
        chatRetractions: {
          "far-bot": { [HOST_ID]: { [OWNER_ID]: "deleted" } },
        },
      });
    });

    const empty = await screen.findByTestId(EMPTY);
    expect(within(empty).getByText(NONE)).toBeTruthy();
    expect(within(empty).queryByText(UNSHOWN)).toBeNull();
    expect(screen.queryByTestId(LOADING)).toBeNull();
  });

  it("keeps the notice for the row that outlasts a retired one, with no loading row back, and waits afresh when the search is typed again", async () => {
    const endReadWait = holdReadWaits();
    handleOfTask().store.setState({ chatListCoverage: "whole" });
    serveTitles(
      [
        ownRow("far-bot", "Needle far", {}),
        ownRow("farther-bot", "Needle farther", {}),
      ],
      25,
    );
    const user = await search("n");
    await endReadWait();
    await screen.findAllByText(UNSHOWN);

    act(() => {
      handleOfTask().store.setState({
        confirmedChatDeletions: [
          { ownerUserId: OWNER_ID, originHostId: HOST_ID, chatId: "far-bot" },
        ],
      });
    });

    expect(screen.getAllByText(UNSHOWN)).not.toHaveLength(0);
    expect(screen.queryByTestId(LOADING)).toBeNull();

    await user.clear(searchInput());
    await enterQuery(user, "n");

    await screen.findByTestId(LOADING);
    expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
    await endReadWait();
    await screen.findAllByText(UNSHOWN);
  });

  it("waits afresh when the search text changes while rows are still awaited", async () => {
    const endReadWait = holdReadWaits();
    serveFarBot();
    const user = await search("n");
    await endReadWait();
    await screen.findAllByText(UNSHOWN);

    await user.type(searchInput(), "e");

    await screen.findByTestId(LOADING);
    expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
    await endReadWait();
    await screen.findAllByText(UNSHOWN);
  });

  it("is retired at once by a confirmed deletion of the chat, with no retraction, and the verdict says none match", async () => {
    serveFarBot();
    await search("n");
    await titlesAsked(1);
    await screen.findByTestId(LOADING);

    act(() => {
      handleOfTask().store.setState({
        confirmedChatDeletions: [
          { ownerUserId: OWNER_ID, originHostId: HOST_ID, chatId: "far-bot" },
        ],
      });
    });

    const empty = await screen.findByTestId(EMPTY);
    expect(within(empty).getByText(NONE)).toBeTruthy();
    expect(screen.queryByTestId(LOADING)).toBeNull();
  });

  describe("under the id of a chat a replaced session carried", () => {
    function carry(ids: string[]): void {
      const store = handleOfTask().store;
      const { recordStandIns } = store.getState();
      act(() => {
        store.setState({
          recordStandIns: {
            ...recordStandIns,
            provisionalChatSourceHosts: Object.fromEntries(
              ids.map((id) => [id, HOST_ID]),
            ),
          },
        });
      });
    }

    function holdCarried(hostId: string): void {
      holdChat(
        chatProjection("carried-bot", {
          title: "Needle carried",
          userId: OWNER_ID,
          hostId,
          chatKind: "bot",
        }),
      );
    }

    function serveCarried(): void {
      serveTitles(
        [
          ownRow("carried-bot", "Needle carried", {
            originHostId: ORIGIN_HOST,
          }),
        ],
        25,
      );
    }

    it("waits for the first answer instead of drawing the carried chat, then draws what the answer holds", async () => {
      holdCarried(HOST_ID);
      carry(["carried-bot"]);
      serveCarried();
      await search("n");
      await titlesAsked(1);
      await screen.findByTestId(LOADING);
      expect(screen.queryByTestId(EMPTY)).toBeNull();
      expect(names()).toEqual([]);

      holdCarried(ORIGIN_HOST);
      carry([]);

      await waitFor(() => {
        expect(names()).toEqual(["Bot: Needle carried"]);
      });
      expect(screen.queryByTestId(LOADING)).toBeNull();
      expect(titleRequests).toHaveLength(1);
    });

    it("says some matches could not be shown when no answer comes within the wait", async () => {
      const endReadWait = holdReadWaits();
      holdCarried(HOST_ID);
      carry(["carried-bot"]);
      serveCarried();
      await search("n");

      await endReadWait();

      await screen.findAllByText(UNSHOWN);

      expect(screen.queryByTestId(LOADING)).toBeNull();
      expect(names()).toEqual([]);
    });

    it("waits afresh when the search text is edited to text whose message hit, in the same carried chat, is already cached", async () => {
      const endReadWait = holdReadWaits();
      handleOfTask().store.setState({ chatListCoverage: "whole" });
      holdChat(
        chatProjection("x-bot", {
          title: "Old A title",
          userId: OWNER_ID,
          hostId: null,
          chatKind: "bot",
        }),
      );
      carry(["x-bot"]);
      serveTitles([], 25);
      serveMessagePages([[ownHit("x-bot", "words")]]);
      const user = await search("needle");
      await endReadWait();
      await screen.findAllByText(UNSHOWN);
      await user.type(searchInput(), "s");
      await messagesAsked(2);
      await endReadWait();
      await screen.findAllByText(UNSHOWN);
      // The earlier text's title answer is dropped so that going back to it
      // asks again, and the answer to that ask can be waited for.
      queryClient.removeQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("epic.listChatRecords"),
      });
      const asked = titleRequests.length;

      await user.keyboard("{Backspace}");
      await titlesAsked(asked + 1);
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });

      expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
      expect(screen.getByTestId(LOADING)).toBeTruthy();
      await endReadWait();
      await screen.findAllByText(UNSHOWN);
    });

    it("still shows a teammate's published row of that id", async () => {
      holdChat(
        chatProjection("dana-bot", {
          title: "Needle held",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        }),
      );
      carry(["dana-bot"]);
      serveTitles(
        [
          ownRow("dana-bot", "Needle dana", {
            ownerUserId: "dana-user",
            originHostId: "dana-host",
            origin: "foreign",
          }),
        ],
        25,
      );
      panel.teammates = teammateTaskBots(
        [teammateChat("dana-bot", { title: "Needle dana" })],
        new Set(),
      );

      await search("n");

      await waitFor(() => {
        expect(names()).toEqual(["Teammate's bot: Needle dana"]);
      });
    });

    function replaceHeld(chatId: string, chat: ChatProjection): void {
      const store = handleOfTask().store;
      const held = store.getState().chats;
      act(() => {
        store.setState({
          chats: {
            allIds: held.allIds.includes(chatId)
              ? held.allIds
              : [...held.allIds, chatId],
            byId: { ...held.byId, [chatId]: chat },
          },
        });
      });
    }

    it("shows nothing of the carried chat for a message hit in it, waits, and draws the hit under the confirmed chat once it arrives", async () => {
      holdChat(
        chatProjection("x-bot", {
          title: "Old A title",
          userId: OWNER_ID,
          hostId: null,
          chatKind: "bot",
        }),
      );
      carry(["x-bot"]);
      serveTitles([], 25);
      serveMessagePages([[ownHit("x-bot", "words")]]);
      await search("needle");
      await screen.findByTestId(LOADING);
      expect(screen.queryAllByTestId("task-panel-bots-search-message")).toEqual(
        [],
      );
      expect(screen.queryAllByText(/Old A title/)).toEqual([]);
      expect(screen.queryByTestId(EMPTY)).toBeNull();

      replaceHeld(
        "x-bot",
        chatProjection("x-bot", {
          title: "Confirmed title",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        }),
      );
      carry([]);

      await screen.findByTestId("task-panel-bots-search-message");
      expect(names()).toEqual(["Bot: Confirmed title"]);
      await waitFor(() => {
        expect(screen.queryByTestId(LOADING)).toBeNull();
      });
    });

    it("says some matches could not be shown for a hit in a carried chat no answer confirms within the wait", async () => {
      const endReadWait = holdReadWaits();
      holdChat(
        chatProjection("x-bot", {
          title: "Old A title",
          userId: OWNER_ID,
          hostId: null,
          chatKind: "bot",
        }),
      );
      carry(["x-bot"]);
      serveTitles([], 25);
      serveMessagePages([[ownHit("x-bot", "words")]]);
      await search("needle");

      await endReadWait();

      await screen.findAllByText(UNSHOWN);

      expect(screen.queryAllByTestId("task-panel-bots-search-message")).toEqual(
        [],
      );
      expect(screen.queryAllByText(/Old A title/)).toEqual([]);
    });

    it("draws a confirmed thread unplaced while its parent bot is carried, and under the bot once the parent is confirmed", async () => {
      holdChat(
        chatProjection("p-bot", {
          title: "Needle parent",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        }),
      );
      holdChat(
        chatProjection("c-thread", {
          title: "Needle child",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "thread",
          threadOf: "p-bot",
        }),
      );
      carry(["p-bot"]);
      serveTitles(
        [
          ownRow("c-thread", "Needle child", {
            chatKind: "thread",
            threadOf: "p-bot",
          }),
        ],
        25,
      );
      await search("needle");
      await waitFor(() => {
        expect(names()).toHaveLength(1);
      });
      expect(names()[0]).not.toContain("Needle parent");

      carry([]);

      await waitFor(() => {
        expect(names()).toEqual(["Thread of Needle parent: Needle child"]);
      });
    });

    it("opens nothing for a served bot result pressed after its held row came back carried, where a legacy host's result still opens", async () => {
      const BOT = () =>
        chatProjection("drawn-bot", {
          title: "Needle drawn",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        });
      holdChat(BOT());
      serveTitles([ownRow("drawn-bot", "Needle drawn", {})], 25);
      await search("needle");
      const button = await screen.findByRole("button", {
        name: /Needle drawn/,
      });
      const store = handleOfTask().store;
      const { recordStandIns } = store.getState();

      store.setState({
        recordStandIns: {
          ...recordStandIns,
          provisionalChatSourceHosts: { "drawn-bot": HOST_ID },
        },
      });
      button.click();

      expect(openedTiles()).toEqual([]);
    });

    it("opens a legacy host's result pressed after its held row came back carried", async () => {
      serveListVersion(16);
      holdChat(
        chatProjection("drawn-bot", {
          title: "Needle drawn",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        }),
      );
      await search("needle");
      const button = await screen.findByRole("button", {
        name: /Needle drawn/,
      });
      const store = handleOfTask().store;
      const { recordStandIns } = store.getState();

      store.setState({
        recordStandIns: {
          ...recordStandIns,
          provisionalChatSourceHosts: { "drawn-bot": HOST_ID },
        },
      });
      button.click();

      expect(openedTiles()).toEqual([{ id: "drawn-bot", hostId: HOST_ID }]);
    });

    it("opens nothing when a result drawn from an unheld chat is pressed after the chat came back carried", async () => {
      serveTitles([ownRow("far-bot", "Needle far", {})], 25);
      await search("needle");
      const button = await screen.findByRole("button", { name: /Needle far/ });
      const store = handleOfTask().store;
      const { recordStandIns } = store.getState();

      store.setState({
        recordStandIns: {
          ...recordStandIns,
          provisionalChatSourceHosts: { "far-bot": HOST_ID },
        },
      });
      button.click();

      expect(openedTiles()).toEqual([]);
      expect(lookups.requests).toEqual([]);
    });
  });

  it("withholds the verdict while a hit's chat has an unknown verdict, before the list is authoritative", async () => {
    handleOfTask().store.setState({
      chatListCoverage: "whole",
      chatRecordListAuthoritative: false,
    });
    serveTitles([], 25);
    serveMessagePages([[ownHit("ghost-thread", "words")]]);
    await search("needle");
    await titlesAsked(1);
    await messagesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    // Where the task lists every chat nothing is read by id, so nothing can
    // settle the hit's chat: its verdict stays unknown.
    expect(lookups.requests).toEqual([]);

    expect(screen.queryByTestId(EMPTY)).toBeNull();
    expect(screen.getByTestId(LOADING)).toBeTruthy();
  });

  it("shows the real result alone, with neither the verdict nor the notice, once the wait is over", async () => {
    const endReadWait = holdReadWaits();
    holdChat(
      chatProjection("real-bot", {
        title: "Needle real",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );
    handleOfTask().store.setState({ chatListCoverage: "whole" });
    serveTitles(
      [
        ownRow("real-bot", "Needle real", {}),
        ownRow("far-bot", "Needle far", {}),
      ],
      25,
    );
    await search("n");
    await titlesAsked(1);
    await endReadWait();
    await waitFor(() => {
      expect(screen.queryByTestId(LOADING)).toBeNull();
    });

    expect(names()).toEqual(["Bot: Needle real"]);
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    expect(screen.queryAllByText(UNSHOWN)).toEqual([]);
  });
});

describe("a retraction of an id a teammate's published chat shares", () => {
  it("keeps the teammate's row, and drops an own unheld row of that id without waiting on it", async () => {
    handleOfTask().store.setState({
      chatListCoverage: "whole",
      chatRetractions: { "dana-bot": { [HOST_ID]: { [OWNER_ID]: "deleted" } } },
    });
    serveTitles(
      [
        ownRow("dana-bot", "Needle dana", {
          ownerUserId: "dana-user",
          originHostId: "dana-host",
          origin: "foreign",
        }),
        ownRow("dana-bot", "Needle own", {}),
      ],
      25,
    );
    panel.teammates = teammateTaskBots(
      [teammateChat("dana-bot", { title: "Needle dana" })],
      new Set(),
    );

    await search("n");

    await waitFor(() => {
      expect(names()).toEqual(["Teammate's bot: Needle dana"]);
    });
    expect(screen.queryByTestId(LOADING)).toBeNull();
  });

  it("gives the true verdict when only an own unheld row of a retracted id matched", async () => {
    handleOfTask().store.setState({
      chatListCoverage: "whole",
      chatRetractions: { "far-bot": { [HOST_ID]: { [OWNER_ID]: "deleted" } } },
    });
    serveTitles([ownRow("far-bot", "Needle far", {})], 25);

    await search("n");

    const empty = await screen.findByTestId(EMPTY);
    expect(
      within(empty).getByText("No bots or threads match your search."),
    ).toBeTruthy();
  });
});

describe("a result opened after the chat it was drawn from left the task", () => {
  it("opens nothing when the read by id brings the id on another computer than the one drawn", async () => {
    holdChat(
      chatProjection("legacy-thread", {
        title: "Needle legacy thread",
        userId: OWNER_ID,
        hostId: null,
        chatKind: "thread",
        threadOf: "missing-bot",
      }),
    );
    lookups.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          ownerUserId: OWNER_ID,
          originHostId: ORIGIN_HOST,
          chatKind: "thread",
        }),
      ),
      absent: [],
      notChat: [],
    });
    serveTitles(
      [
        ownRow("legacy-thread", "Needle legacy thread", {
          chatKind: "thread",
          threadOf: "missing-bot",
        }),
      ],
      25,
    );
    await search("needle");
    const button = await screen.findByRole("button", {
      name: /Needle legacy thread/,
    });
    const store = handleOfTask().store;
    const held = store.getState().chats;
    const { ["legacy-thread"]: left, ...rest } = held.byId;

    expect(left.id).toBe("legacy-thread");
    store.setState({
      chats: {
        allIds: held.allIds.filter((id) => id !== "legacy-thread"),
        byId: rest,
      },
    });
    button.click();

    await waitFor(() => {
      expect(lookups.requests).toEqual([["legacy-thread"]]);
    });
    expect(openedTiles()).toEqual([]);
  });

  it("opens nothing when the viewer changed before a held bot's stale button was pressed, and sends no read", async () => {
    holdChat(
      chatProjection("held-bot", {
        title: "Needle held",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );
    serveTitles([ownRow("held-bot", "Needle held", {})], 25);
    await search("needle");
    const button = await screen.findByRole("button", { name: /Needle held/ });
    const meta = useAuthStore.getState().contextMetadata;
    if (meta === null) throw new Error("not signed in");

    useAuthStore.setState({
      contextMetadata: { ...meta, userId: "someone-else" },
    });
    button.click();

    expect(openedTiles()).toEqual([]);
    expect(lookups.requests).toEqual([]);
  });
});

describe("a retraction of an id an unmatched teammate row shares", () => {
  it("still waits for the cloud list, with no verdict", async () => {
    cloudList.fetchStatus = "fetching";
    handleOfTask().store.setState({
      chatRetractions: { "dana-bot": { [HOST_ID]: { [OWNER_ID]: "deleted" } } },
    });
    serveTitles(
      [
        ownRow("dana-bot", "Needle dana", {
          ownerUserId: "dana-user",
          originHostId: "dana-host",
          origin: "foreign",
        }),
      ],
      25,
    );
    await search("needle");
    await titlesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(screen.getByTestId(LOADING)).toBeTruthy();
    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });
});

describe("a row owned by an environment, as the person's own", () => {
  it("draws as an own bot the task does not hold, and opens through a read by id", async () => {
    lookups.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          ownerUserId: "env_team",
          originHostId: HOST_ID,
          chatKind: "bot",
        }),
      ),
      absent: [],
      notChat: [],
    });
    serveTitles(
      [ownRow("env-bot", "Needle env", { ownerUserId: "env_team" })],
      25,
    );
    const user = await search("needle");

    await user.click(await screen.findByRole("button", { name: /Needle env/ }));

    await waitFor(() => {
      expect(openedTiles()).toEqual([{ id: "env-bot", hostId: HOST_ID }]);
    });
    expect(lookups.requests).toEqual([["env-bot"]]);
  });
});

describe("a held chat that names no computer", () => {
  const NAMELESS = () =>
    chatProjection("nameless-bot", {
      title: "Needle nameless",
      userId: OWNER_ID,
      hostId: null,
      chatKind: "bot",
    });

  it("is the session host's: a row for it there draws the held row", async () => {
    holdChat(NAMELESS());
    serveTitles([ownRow("nameless-bot", "Needle nameless", {})], 25);

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle nameless"]);
    });
  });

  it("is not another computer's: a row for it there is dropped, and the held chat is not lent to it", async () => {
    holdChat(NAMELESS());
    serveTitles(
      [
        ownRow("nameless-bot", "Needle nameless", {
          originHostId: ORIGIN_HOST,
        }),
      ],
      25,
    );

    await search("needle");

    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });
});

describe("a held chat that names neither computer nor owner", () => {
  const LEGACY = () =>
    chatProjection("legacy-bot", {
      title: "Needle legacy",
      userId: null,
      hostId: null,
      chatKind: "bot",
    });

  it("is the session host's and the viewer's: a row of the viewer's on that host draws the held row", async () => {
    holdChat(LEGACY());
    serveTitles([ownRow("legacy-bot", "Needle legacy", {})], 25);

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle legacy"]);
    });
  });

  it("is not another computer's: a row for it there is dropped", async () => {
    holdChat(LEGACY());
    serveTitles(
      [ownRow("legacy-bot", "Needle legacy", { originHostId: ORIGIN_HOST })],
      25,
    );

    await search("needle");

    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });
});

describe("a held chat a replaced session carried, found on a host without title search", () => {
  it("still matches by its title, as the panel matches held titles itself", async () => {
    serveListVersion(16);
    holdChat(
      chatProjection("legacy-carried", {
        title: "Needle carried",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );
    const store = handleOfTask().store;
    const { recordStandIns } = store.getState();
    act(() => {
      store.setState({
        recordStandIns: {
          ...recordStandIns,
          provisionalChatSourceHosts: { "legacy-carried": HOST_ID },
        },
      });
    });

    await search("needle");

    await waitFor(() => {
      expect(names()).toContain("Bot: Needle carried");
    });
  });
});

describe("a served message hit in a held bot, pressed after the bot's row came back carried", () => {
  async function drawnHit(): Promise<HTMLElement> {
    serveTitles([], 25);
    serveMessagePages([[ownHit(BOT_ID, "words")]]);
    await search("needle");
    return screen.findByTestId("task-panel-bots-search-message");
  }

  it("opens the bot when nothing was carried", async () => {
    const hit = await drawnHit();

    hit.click();

    expect(tileIds()).toContain(BOT_ID);
  });

  it("opens nothing when the row was carried between the draw and the press", async () => {
    const hit = await drawnHit();
    const store = handleOfTask().store;
    const { recordStandIns } = store.getState();

    store.setState({
      recordStandIns: {
        ...recordStandIns,
        provisionalChatSourceHosts: { [BOT_ID]: HOST_ID },
      },
    });
    hit.click();

    expect(tileIds()).not.toContain(BOT_ID);
  });
});

describe("a legacy host's result of a held chat that names no computer, pressed after the session moved to another host", () => {
  it("opens nothing, as the chat is now on the new host's", async () => {
    serveListVersion(16);
    holdChat(
      chatProjection("nameless-bot", {
        title: "Needle nameless",
        userId: OWNER_ID,
        hostId: null,
        chatKind: "bot",
      }),
    );
    await search("needle");
    const button = await screen.findByRole("button", {
      name: /Needle nameless/,
    });
    const handle = handleOfTask();
    const before = getEpicSessionHandleHostId(handle);

    try {
      handleHostIds.set(handle, ORIGIN_HOST);
      button.click();
    } finally {
      handleHostIds.set(handle, before);
    }

    expect(openedTiles()).toEqual([]);
  });
});

describe("a result of a held chat that names no owner, pressed after the task stamps the viewer on it", () => {
  it("still opens the chat", async () => {
    holdChat(
      chatProjection("ownerless-bot", {
        title: "Needle ownerless",
        userId: null,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );
    serveTitles([ownRow("ownerless-bot", "Needle ownerless", {})], 25);
    await search("needle");
    const button = await screen.findByRole("button", {
      name: /Needle ownerless/,
    });
    const store = handleOfTask().store;
    const held = store.getState().chats;

    store.setState({
      chats: {
        ...held,
        byId: {
          ...held.byId,
          "ownerless-bot": { ...held.byId["ownerless-bot"], userId: OWNER_ID },
        },
      },
    });
    button.click();

    expect(openedTiles()).toEqual([{ id: "ownerless-bot", hostId: HOST_ID }]);
  });
});

describe("a result of a held chat that names no computer, pressed after the session moved to another host", () => {
  const NAMELESS = () =>
    chatProjection("nameless-bot", {
      title: "Needle nameless",
      userId: OWNER_ID,
      hostId: null,
      chatKind: "bot",
    });

  it("opens the held chat, on the host the session is on, when nothing moved", async () => {
    holdChat(NAMELESS());
    serveTitles([ownRow("nameless-bot", "Needle nameless", {})], 25);
    const user = await search("needle");

    await user.click(
      await screen.findByRole("button", { name: /Needle nameless/ }),
    );

    expect(openedTiles()).toEqual([{ id: "nameless-bot", hostId: HOST_ID }]);
  });

  it("opens nothing: the chat is now on the new host's, which the drawn row did not name", async () => {
    holdChat(NAMELESS());
    serveTitles([ownRow("nameless-bot", "Needle nameless", {})], 25);
    await search("needle");
    const button = await screen.findByRole("button", {
      name: /Needle nameless/,
    });
    const handle = handleOfTask();
    const before = getEpicSessionHandleHostId(handle);

    try {
      handleHostIds.set(handle, ORIGIN_HOST);
      button.click();
    } finally {
      handleHostIds.set(handle, before);
    }

    expect(openedTiles()).toEqual([]);
  });
});

describe("a held chat the host's title row names, once it is archived", () => {
  const HELD = () =>
    chatProjection("late-bot", {
      title: "Needle late",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    });

  function archiveIt(): void {
    const store = handleOfTask().store;
    const held = store.getState().chats;
    act(() => {
      store.setState({
        chats: {
          ...held,
          byId: {
            ...held.byId,
            "late-bot": { ...held.byId["late-bot"], archivedAt: 5 },
          },
        },
      });
    });
  }

  it("drops out of the results with no new request while archived chats are hidden", async () => {
    holdChat(HELD());
    serveTitles([ownRow("late-bot", "Needle late", {})], 25);
    await search("needle");
    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle late"]);
    });

    archiveIt();

    await waitFor(() => {
      expect(names()).toEqual([]);
    });
    expect(titleRequests).toHaveLength(1);
  });

  it("stays while archived chats show", async () => {
    showArchive(CHAT_ARCHIVE_VISIBILITY.All);
    holdChat(HELD());
    serveTitles([ownRow("late-bot", "Needle late", {})], 25);
    await search("needle");
    await waitFor(() => {
      expect(names()).toHaveLength(1);
    });

    archiveIt();

    expect(
      handleOfTask().store.getState().chats.byId["late-bot"].archivedAt,
    ).toBe(5);
    expect(names()).toHaveLength(1);
  });
});

describe("a result pressed after the task holds another chat under its id", () => {
  it("opens nothing", async () => {
    serveTitles([ownRow(BOT_ID, "Needle helper", {})], 25);
    await search("needle");
    const button = await screen.findByRole("button", {
      name: /Needle helper/,
    });
    const store = handleOfTask().store;
    const held = store.getState().chats;

    act(() => {
      store.setState({
        chats: {
          ...held,
          byId: {
            ...held.byId,
            [BOT_ID]: { ...held.byId[BOT_ID], userId: "someone-else" },
          },
        },
      });
      button.click();
    });

    expect(openedTiles()).toEqual([]);
  });
});

describe("a message hit and the computer a chat is on", () => {
  it("gives a title row no snippet for a chat on another computer, and shows the hit nowhere", async () => {
    holdChat(
      chatProjection("far-thread", {
        title: "Needle far thread",
        userId: OWNER_ID,
        hostId: ORIGIN_HOST,
        chatKind: "thread",
        threadOf: BOT_ID,
      }),
    );
    serveTitles(
      [
        ownRow("far-thread", "Needle far thread", {
          chatKind: "thread",
          threadOf: BOT_ID,
          originHostId: ORIGIN_HOST,
        }),
      ],
      25,
    );
    serveMessagePages([[ownHit("far-thread", "far words")]]);

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Thread of Needle helper: Needle far thread"]);
    });
    await messagesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryAllByTestId("task-panel-bots-search-message")).toEqual(
      [],
    );
  });
});

describe("a teammate's row beside a held chat of the same id", () => {
  it("shows the teammate's row, and drops an own row of that id on another computer", async () => {
    serveTitles(
      [
        ownRow(BOT_ID, "Needle teammate", {
          ownerUserId: "dana-user",
          originHostId: "dana-host",
          origin: "foreign",
        }),
        ownRow(BOT_ID, "Needle own elsewhere", { originHostId: ORIGIN_HOST }),
      ],
      25,
    );
    panel.teammates = teammateTaskBots(
      [teammateChat(BOT_ID, { title: "Needle teammate" })],
      new Set(),
    );

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Teammate's bot: Needle teammate"]);
    });
  });
});

describe("a teammate's archived row", () => {
  it("is not shown when the cloud list still has the chat as unarchived", async () => {
    showArchive(CHAT_ARCHIVE_VISIBILITY.All);
    serveTitles(
      [
        ownRow("dana-bot", "Needle dana", {
          ownerUserId: "dana-user",
          originHostId: "dana-host",
          origin: "foreign",
          archived: true,
          archivedAt: 4,
        }),
      ],
      25,
    );
    panel.teammates = teammateTaskBots(
      [teammateChat("dana-bot", { title: "Needle dana" })],
      new Set(),
    );

    await search("needle");

    await titlesAsked(2);
    await screen.findByTestId(EMPTY);
    expect(names()).toEqual([]);
  });
});

describe("no verdict while a message page is on its way", () => {
  it.each([
    { host: "serving title search", minor: 17 },
    { host: "legacy", minor: 16 },
  ])("on a $host host", async ({ minor }) => {
    serveListVersion(minor);
    const gate = Promise.withResolvers<void>();
    serveMessagePages([[ownHit("task-search-agent", "worker words")], []]);
    const pages = panel.searchHandler;
    panel.searchHandler = async (params) => {
      if (params.messageCursor !== null) await gate.promise;
      return pages(params);
    };
    const user = await search("zzz");
    await user.click(await screen.findByRole("button", { name: MORE }));
    await messagesAsked(2);

    expect(screen.queryByTestId(EMPTY)).toBeNull();
    gate.resolve();

    const verdict = await screen.findByTestId(EMPTY);
    expect(within(verdict).getByText("…and no messages match.")).toBeTruthy();
  });
});

describe("two presses before the row redraws", () => {
  const FOUR = [
    ownRow("page-a", "Needle a", {}),
    ownRow("page-b", "Needle b", {}),
    ownRow("page-c", "Needle c", {}),
    ownRow("page-d", "Needle d", {}),
  ];

  function pressTwice(button: HTMLElement): void {
    act(() => {
      button.click();
      button.click();
    });
  }

  it("send one page request per source for Show more matches", async () => {
    serveTitles(FOUR, 1);
    serveMessagePages([[ownHit(BOT_ID, "a")], [ownHit(THREAD_ID, "b")], []]);
    await search("needle");
    await screen.findByTestId("task-panel-bots-search-message");
    await waitFor(() => {
      expect(names()).toContain("Bot: Needle a");
    });

    pressTwice(await screen.findByRole("button", { name: MORE }));

    await titlesAsked(2);
    await messagesAsked(2);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(titleRequests.map((ask) => ask.after)).toEqual([null, "o1"]);
    expect(requests.map((ask) => ask.cursor)).toEqual([null, "m1"]);
    await waitFor(() => {
      expect(
        screen.getAllByTestId("task-panel-bots-search-message"),
      ).toHaveLength(2);
    });
  });

  it("send one page request for a title Retry", async () => {
    serveTitles(FOUR, 1);
    const base = panel.titleHandler;
    let failing = true;
    panel.titleHandler = (select) =>
      select.after !== null && failing
        ? Promise.reject(rpcFailure("RPC_ERROR"))
        : base(select);
    const user = await search("needle");
    await waitFor(() => {
      expect(names()).toContain("Bot: Needle a");
    });
    await user.click(await screen.findByRole("button", { name: MORE }));
    await screen.findByText(FAILED);
    failing = false;
    const before = titleRequests.length;

    pressTwice(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(names()).toContain("Bot: Needle b");
    });
    expect(titleRequests.length - before).toBe(1);
  });

  it("send one page request for a message Retry", async () => {
    serveTitles([], 25);
    serveMessagePages([[ownHit(BOT_ID, "a")], [ownHit(THREAD_ID, "b")]]);
    const pages = panel.searchHandler;
    let failing = true;
    panel.searchHandler = (params) => {
      if (params.messageCursor !== null && failing) {
        throw rpcFailure("E_INVALID_ARGUMENT");
      }
      return pages(params);
    };
    const user = await search("needle");
    await user.click(await screen.findByRole("button", { name: MORE }));
    await screen.findByRole("button", { name: "Retry" });
    failing = false;
    const before = requests.length;

    pressTwice(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(names()).toHaveLength(2);
    });
    expect(requests.length - before).toBe(1);
  });

  it("send one request for the first page's Retry", async () => {
    const base = panel.titleHandler;
    let failing = true;
    panel.titleHandler = (select) =>
      failing ? Promise.reject(rpcFailure("FORBIDDEN")) : base(select);
    await search("needle");
    await screen.findByText(FAILED);
    failing = false;
    const before = titleRequests.length;

    pressTwice(screen.getByRole("button", { name: "Retry" }));

    await screen.findByTestId(EMPTY);
    expect(titleRequests.length - before).toBe(1);
  });
});

describe("a teammate's chat the host's titles name before the cloud list answers", () => {
  const DANA_ROW = ownRow("dana-bot", "Needle dana", {
    ownerUserId: "dana-user",
    originHostId: "dana-host",
    origin: "foreign",
  });

  function listPending(): void {
    cloudList.isPending = true;
    cloudList.fetchStatus = "fetching";
  }

  function listAnswered(): void {
    cloudList.isPending = false;
    cloudList.fetchStatus = "idle";
  }

  it("shows no verdict while the list is pending, and shows the row once the list answers with it, with no new title request", async () => {
    listPending();
    serveTitles([DANA_ROW], 25);
    const user = userEvent.setup();
    const view = render(<SearchPanel />);
    await enterQuery(user, "needle");
    await titlesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    listAnswered();
    panel.teammates = teammateTaskBots(
      [teammateChat("dana-bot", { title: "Needle dana" })],
      new Set(),
    );
    view.rerender(<SearchPanel />);

    await waitFor(() => {
      expect(names()).toEqual(["Teammate's bot: Needle dana"]);
    });
    expect(titleRequests).toHaveLength(1);
  });

  it("shows no verdict while the cached list refetches, and shows the row once the refetch brings it, with no new title request", async () => {
    cloudList.fetchStatus = "fetching";
    serveTitles([DANA_ROW], 25);
    const user = userEvent.setup();
    const view = render(<SearchPanel />);
    await enterQuery(user, "needle");
    await titlesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    listAnswered();
    panel.teammates = teammateTaskBots(
      [teammateChat("dana-bot", { title: "Needle dana" })],
      new Set(),
    );
    view.rerender(<SearchPanel />);

    await waitFor(() => {
      expect(names()).toEqual(["Teammate's bot: Needle dana"]);
    });
    expect(titleRequests).toHaveLength(1);
  });

  it("shows the verdict once the list answers without the chat", async () => {
    listPending();
    serveTitles([DANA_ROW], 25);
    const user = userEvent.setup();
    const view = render(<SearchPanel />);
    await enterQuery(user, "needle");
    await titlesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    listAnswered();
    view.rerender(<SearchPanel />);

    expect(await screen.findByTestId(EMPTY)).toBeTruthy();
  });
});

describe("a title-only result of a host without title search", () => {
  it("goes the hit route, which opens no tile of its own here, and not the open-as route that opens the held chat's tile", async () => {
    serveListVersion(16);
    holdChat(
      chatProjection("orphan-thread", {
        title: "Needle orphan",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: "missing-bot",
      }),
    );
    const user = await search("needle");

    await user.click(
      await screen.findByRole("button", { name: /Needle orphan/ }),
    );

    expect(tileIds()).not.toContain("orphan-thread");
    expect(lookups.requests).toEqual([]);
  });
});

describe("a host without title search while the list is widening to the whole one", () => {
  /** The host downgraded to @1.12: the whole list is asked for, and the unarchived rows are all that is proven. */
  function widening(): void {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 0 },
      "epic.listChatRecords": { major: 1, minor: 16 },
    });
    handleOfTask().store.setState({
      requestedChatListCoverage: "whole",
      chatListCoverage: "unarchived",
    });
  }

  it("shows the search as loading, not as finding nothing, for a title the task never held", async () => {
    widening();

    await search("ghost");
    // The message search has answered with nothing: what is still loading is the widening.
    await messagesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(screen.getByTestId(LOADING)).toBeTruthy();
    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });

  it("draws no held match, archived or not, until the whole list is proven, and then draws them", async () => {
    showArchive(CHAT_ARCHIVE_VISIBILITY.All);
    holdChat(
      chatProjection("held-archived", {
        title: "Needle archived",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
        archivedAt: 3,
      }),
    );
    widening();

    await search("needle");
    // The message search has answered with nothing: what is still loading is the widening.
    await messagesAsked(1);
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(screen.getByTestId(LOADING)).toBeTruthy();
    expect(names()).toEqual([]);
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    act(() => {
      handleOfTask().store.setState({ chatListCoverage: "whole" });
    });
    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle helper", "Bot: Needle archived"]);
    });
    expect(screen.queryByTestId(LOADING)).toBeNull();
  });
});

describe("a displayed host title page while the list widens to the whole one", () => {
  it("withdraws stale titles on version loss and waits for the whole list before matching locally", async () => {
    serveTitles([ownRow("unheld-needle", "Needle unheld", {})], 25);
    await search("needle");
    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle unheld"]);
    });

    // The version is lost while the list is still partial, before any widening.
    act(() => {
      resetNegotiatedManifests();
      recordNegotiatedHostManifest(HOST_ID, {
        "chat.search": { major: 1, minor: 0 },
      });
    });
    await waitFor(() => {
      expect(names()).toEqual([]);
    });
    expect(screen.getByTestId(LOADING)).toBeTruthy();
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    act(() => {
      handleOfTask().store.getState().requestChatListCoverage("whole", HOST_ID);
    });
    expect(names()).toEqual([]);
    expect(screen.getByTestId(LOADING)).toBeTruthy();
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    act(() => {
      handleOfTask().store.setState({ chatListCoverage: "whole" });
    });
    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle helper"]);
    });
    expect(screen.queryByTestId(LOADING)).toBeNull();
    expect(screen.queryByTestId(EMPTY)).toBeNull();
  });

  it("starts the same query afresh after coverage changes twice in one render", async () => {
    serveTitles([ownRow("first-answer", "Needle first", {})], 25);
    await search("needle");
    await titlesAsked(1);
    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle first"]);
    });

    serveTitles([ownRow("second-answer", "Needle second", {})], 25);
    act(() => {
      const state = handleOfTask().store.getState();
      state.requestChatListCoverage("whole", HOST_ID);
      state.requestChatListCoverage("unarchived", HOST_ID);
    });

    await titlesAsked(2);
    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle second"]);
    });
  });
});

describe("a Team bot the host's search gives no role", () => {
  const ORPHAN_TITLE = "Needle team";

  /** The task holds the orphan, and the host names it only to a search for every role. */
  function holdOrphan(
    settled: boolean,
    namedKind: ChatRecordSummaryV116["chatKind"],
  ): void {
    const store = handleOfTask().store;
    const { chats } = store.getState();
    act(() => {
      store.setState(
        teamOrphanTaskState({
          chats: chats.allIds.map((id) => chats.byId[id]),
          hostId: HOST_ID,
          title: ORPHAN_TITLE,
          settled,
        }),
      );
    });
    serveTitles(
      [
        ownRow(BOT_ID, "Needle helper", {}),
        ownRow(TEAM_ORPHAN, ORPHAN_TITLE, {
          chatKind: namedKind,
          ownerUserId: TEAM_RECORD_OWNER,
          parentChatId: TEAM_PARENT,
          parentKind: "none",
        }),
      ],
      25,
    );
  }

  it("is matched by its title beside the host's matches, once", async () => {
    holdOrphan(true, undefined);

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle helper", `Bot: ${ORPHAN_TITLE}`]);
    });
  });

  it("is left out of a search its title does not contain", async () => {
    holdOrphan(true, undefined);

    await search("helper");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle helper"]);
    });
  });

  it("is not added before the task's census settles", async () => {
    holdOrphan(false, undefined);

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle helper"]);
    });
  });

  it("is listed once when the host's answer now names it a bot", async () => {
    holdOrphan(true, "bot");

    await search("needle");

    await waitFor(() => {
      expect(names()).toEqual(["Bot: Needle helper", `Bot: ${ORPHAN_TITLE}`]);
    });
  });
});

describe("with the unarchived-first list off, on a computer that serves 1.18", () => {
  beforeEach(() => {
    listSwitch.on = false;
    serveListVersion(18);
    handleOfTask().store.setState({
      requestedChatListCoverage: "whole",
      chatListCoverage: "whole",
    });
  });

  it("finds a held bot by its title, and sends no title search", async () => {
    holdChat(
      chatProjection("held-bot", {
        title: "Needle held",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    );

    await search("needle");

    await waitFor(() => {
      expect(names()).toContain("Bot: Needle held");
    });
    await messagesAsked(1);
    expect(titleRequests).toEqual([]);
  });
});
