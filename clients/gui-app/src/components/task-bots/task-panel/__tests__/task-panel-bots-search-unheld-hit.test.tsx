import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  answer,
  messageMatch,
  panel,
  queryClient,
  requests,
  searchInput,
} from "./task-panel-bots-search-fixture";
import { SearchPanel } from "./task-panel-bots-search-harness";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createLookupHost,
  allAbsent,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSessionFor,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
  chatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const LONE_THREAD = "task-search-lone-thread";
const OTHER_CHATS = "Other bots and threads in this task";

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;

/**
 * The task the search runs in is a session for the signed-in viewer that
 * holds only the bot, as a task listing only unarchived chats does, with its
 * chats read by id from `host`.
 */
beforeEach(() => {
  coolAllEpics();
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSessionFor(EPIC_ID);
  session.store.setState({ chatRecordListAuthoritative: true });
  session.store.getState().applyChatRecords(
    [
      lookupRow(BOT_ID, {
        chatKind: "bot",
        title: "Needle helper",
        originHostId: HOST_ID,
      }),
    ],
    null,
  );
  handleHostIds.set(session, HOST_ID);
  host = createLookupHost(13, LOOKUP_VIEWER);
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
    "epic.listChatRecords": { major: 1, minor: 13 },
  });
  detach = attachChatLookupTransport(session.store, host.transport);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => session);
  });
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        chatKind: "thread",
        threadOf: BOT_ID,
        title: "Lone thread",
        originHostId: HOST_ID,
        archived: true,
        archivedAt: 9,
      }),
    ),
    absent: [],
    notChat: [],
  });
  panel.searchHandler = () =>
    answer([
      {
        ...messageMatch(LONE_THREAD, "assistant", "the matching passage"),
        ownerUserId: LOOKUP_VIEWER,
        title: "Lone thread",
      },
    ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
  useAuthStore.getState().setSignedOut();
});

describe("a message hit in a chat the task does not hold", () => {
  it("reads the chat by id, and lists it among the task's other chats once held", async () => {
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    const region = await screen.findByRole("region", { name: OTHER_CHATS });
    expect(
      within(region).getByRole("button", { name: /Lone thread/ }),
    ).toBeDefined();
    expect(host.requests).toEqual([[LONE_THREAD]]);
  });

  it("reads nothing while the task lists every chat", async () => {
    session.store.setState({ chatListCoverage: "whole" });
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await waitFor(() => {
      expect(requests.length).toBeGreaterThan(0);
    });
    expect(host.requests).toEqual([]);
  });

  it("reads a hit whose chat id holds a NUL character as that one id", async () => {
    const nulId = "task-search\u0000lone-thread";
    panel.searchHandler = () =>
      answer([
        {
          ...messageMatch(nulId, "assistant", "the matching passage"),
          ownerUserId: LOOKUP_VIEWER,
          title: "Lone thread",
        },
      ]);
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await expect.poll(() => host.requests).toEqual([[nulId]]);
  });
});

/** The message search has answered, so a loading row now is the read's, not the search's. */
async function messagesAnswered(): Promise<void> {
  await waitFor(() => {
    expect(requests.length).toBeGreaterThan(0);
  });
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
  });
}

describe("a served message hit in a chat the task is still reading by id", () => {
  const NONE = "No bots or threads match your search.";
  const UNSHOWN = "Some matches couldn’t be shown.";
  const LOADING = "task-panel-bots-search-loading";
  const EMPTY = "task-panel-bots-search-empty";

  it("shows the loading row, not a verdict, while the read is out, and draws the chat once it answers", async () => {
    const gate = Promise.withResolvers<void>();
    const read = host.answer;
    host.answer = async (ids) => {
      if (ids.length > 0) await gate.promise;
      return read(ids);
    };
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await messagesAnswered();
    expect(screen.getByTestId(LOADING)).toBeDefined();
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    gate.resolve();
    const region = await screen.findByRole("region", { name: OTHER_CHATS });
    expect(
      within(region).getByRole("button", { name: /Lone thread/ }),
    ).toBeDefined();
    await waitFor(() => {
      expect(screen.queryByTestId(LOADING)).toBeNull();
    });
  });

  it("waits for a chat the list wrote but the task has yet to project, and draws it once it is", async () => {
    const refs = session.store.getState().chatRecordRefs;
    session.store.setState({
      chatRecordRefs: {
        ...refs,
        byKey: {
          ...refs.byKey,
          "lone-thread-ref": {
            chatId: LONE_THREAD,
            ownerUserId: LOOKUP_VIEWER,
            hostId: HOST_ID,
            title: "Lone thread",
            publicId: undefined,
            pendingMove: false,
            deltaSeq: null,
            readById: null,
          },
        },
      },
    });
    expect(chatLookupVerdict(session.store, LONE_THREAD)).toBe("held");
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await messagesAnswered();
    expect(screen.getByTestId(LOADING)).toBeDefined();
    expect(screen.queryByTestId(EMPTY)).toBeNull();
    act(() => {
      session.store.getState().applyChatRecords(
        [
          lookupRow(LONE_THREAD, {
            chatKind: "thread",
            threadOf: BOT_ID,
            title: "Lone thread",
            originHostId: HOST_ID,
            archived: true,
            archivedAt: 9,
          }),
        ],
        null,
      );
    });
    await screen.findByRole("region", { name: OTHER_CHATS });
  });

  it("gives no loading row on a host without title search while a read is out", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 0 },
      "epic.listChatRecords": { major: 1, minor: 12 },
    });
    const gate = Promise.withResolvers<void>();
    const read = host.answer;
    host.answer = async (ids) => {
      if (ids.length > 0) await gate.promise;
      return read(ids);
    };
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await waitFor(() => {
      expect(requests.length).toBeGreaterThan(0);
    });
    expect(screen.queryByTestId(LOADING)).toBeNull();
    gate.resolve();
  });

  it("gives the plain verdict when the read finds no such chat", async () => {
    host.answer = allAbsent;
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    const empty = await screen.findByTestId(EMPTY);
    expect(within(empty).getByText(NONE)).toBeDefined();
  });

  it("says some matches could not be shown when the read fails and the wait runs out", async () => {
    const realSetTimeout = globalThis.setTimeout;
    vi.stubGlobal(
      "setTimeout",
      (handler: () => void, timeout: number | undefined) =>
        realSetTimeout(handler, timeout === CHAT_READ_WAIT_MS ? 50 : timeout),
    );
    host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    expect((await screen.findAllByText(UNSHOWN)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId(LOADING)).toBeNull();
  });
});

describe("a served message hit in a chat the read found but the task has yet to project", () => {
  const NONE = "No bots or threads match your search.";
  const LOADING = "task-panel-bots-search-loading";
  const EMPTY = "task-panel-bots-search-empty";

  it("settles at once for another person's chat, which the task never takes in: the plain verdict", async () => {
    host.answer = (ids): LookupReply => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          ownerUserId: "someone-else",
          origin: "foreign",
          chatKind: "thread",
          threadOf: BOT_ID,
          title: "Their thread",
          originHostId: HOST_ID,
        }),
      ),
      absent: [],
      notChat: [],
    });
    panel.searchHandler = () =>
      answer([
        {
          ...messageMatch(LONE_THREAD, "assistant", "the matching passage"),
          ownerUserId: "someone-else",
          title: "Their thread",
        },
      ]);
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    const empty = await screen.findByTestId(EMPTY);
    expect(within(empty).getByText(NONE)).toBeDefined();
    expect(screen.queryByTestId(LOADING)).toBeNull();
  });

  it("waits for the person's own chat while it is held by the read but not projected, and draws it once it is", async () => {
    render(<SearchPanel />);
    await userEvent.setup().type(searchInput(), "passage");
    await screen.findByRole("region", { name: OTHER_CHATS });
    const projected = session.store.getState().chats;
    const lone = projected.byId[LONE_THREAD];

    act(() => {
      session.store.setState({
        chats: {
          allIds: projected.allIds.filter((id) => id !== LONE_THREAD),
          byId: Object.fromEntries(
            Object.entries(projected.byId).filter(([id]) => id !== LONE_THREAD),
          ),
        },
      });
    });

    await messagesAnswered();
    expect(screen.getByTestId(LOADING)).toBeDefined();
    expect(screen.queryByTestId(EMPTY)).toBeNull();

    act(() => {
      session.store.setState({ chats: projected });
    });

    expect(lone.id).toBe(LONE_THREAD);
    await screen.findByRole("region", { name: OTHER_CHATS });
    await waitFor(() => {
      expect(screen.queryByTestId(LOADING)).toBeNull();
    });
  });
});

describe("a message-only result pressed after its chat came back carried", () => {
  function carryLoneThread(): void {
    const { recordStandIns } = session.store.getState();
    session.store.setState({
      recordStandIns: {
        ...recordStandIns,
        provisionalChatSourceHosts: { [LONE_THREAD]: HOST_ID },
      },
    });
  }

  function parkedJump() {
    return useChatTranscriptJumpStore.getState().requestsByChatId[
      chatTranscriptJumpKey(HOST_ID, LONE_THREAD)
    ];
  }

  it("opens nothing where a host answered the search", async () => {
    render(<SearchPanel />);
    await userEvent.setup().type(searchInput(), "passage");
    const region = await screen.findByRole("region", { name: OTHER_CHATS });
    const button = within(region).getByRole("button", { name: /Lone thread/ });

    carryLoneThread();
    button.click();

    expect(parkedJump()).toBeUndefined();
  });

  it("opens it when nothing was carried, so the guard is what stops it", async () => {
    render(<SearchPanel />);
    await userEvent.setup().type(searchInput(), "passage");
    const region = await screen.findByRole("region", { name: OTHER_CHATS });
    const button = within(region).getByRole("button", { name: /Lone thread/ });

    button.click();

    expect(parkedJump()).toBeDefined();
  });
});
