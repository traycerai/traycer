import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  AUTH_CONTEXT,
  CHAT_A,
  CHAT_B,
  NODE,
  SAVED_POSITION_IDENTITY,
  armFixture,
  feedPageAt,
  feedReadFixture,
  openerCalls,
  chatMessagesFixture,
  type PairReadPageFixture,
  pairReadFixture,
  configureFeed,
  tabTile,
  tile,
  openTask,
  addThreads,
  setup,
  setupWithThreads,
  sent,
  pageAt,
  unevenReads,
  holdInSharedFeed,
  reads,
  openedFeed,
  wholeFeed,
  refusedToFeed,
  publish,
  deliver,
  expectNotice,
  onlyPage,
  EMPTY_PAGE,
  emptyPageBefore,
  liveMessage,
  REFUSED_PAIRS,
  UNAVAILABLE_NOTICE,
  rowTop,
  reachFirstMessage,
  readUpFrom,
  expectUnavailable,
  expectBubble,
  catchUp,
} from "./agent-conversation-tab-test-support";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostCommunicationGraphFeedPageResponseV10 } from "@traycer/protocol/host/epic/communication-graph";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import { useAuthStore } from "@/stores/auth/auth-store";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  deferred,
  pairCursor,
  pairEvent,
  pairPosition,
} from "./pair-read-fixtures";

describe("agent conversation history states", () => {
  it("draws the pair page without leaving the whole-task loading notice", async () => {
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 101,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Pair page row",
            originRefId: "receipt-pair",
          }),
        ],
        next: null,
        resumeCursor: pairCursor(101),
      },
    ];
    setup(true, true);
    await reads(1);

    expectBubble("Pair page row");
    expectNotice("");
    expect(screen.queryByText("Loading this task's messages…")).toBeNull();
  });

  it("stays loading until the newest page says there is nothing between them", async () => {
    const newest = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [newest.promise];
    setup(true, true);
    expectNotice("Loading this task's messages…");
    expect(screen.queryByText("Start the conversation")).toBeNull();
    expect(screen.queryByText("Send a message to get started.")).toBeNull();

    await act(async () => {
      newest.resolve(EMPTY_PAGE);
      await newest.promise;
    });

    expectNotice("No messages between them yet.");
  });

  it("reads older pages until a pending landing target arrives", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, "receipt-target");
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Newest pair row",
            originRefId: "receipt-newest",
          }),
        ],
        next: pairPosition(100),
        resumeCursor: pairCursor(104),
      },
      {
        result: "page",
        events: [
          pairEvent({
            id: 99,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Older landing target",
            originRefId: "receipt-target",
          }),
        ],
        next: null,
        resumeCursor: null,
      },
    ];
    setup(true, true);
    await reads(2);

    expect(screen.getByText("Older landing target")).toBeTruthy();
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairPosition(100),
    ]);
  });

  it("reads older pages until a saved free-scrolling anchor arrives", async () => {
    const rowKey = "agent-conversation:host-a:99";
    saveChatTabState({
      identity: SAVED_POSITION_IDENTITY,
      mode: "free-scrolling",
      anchorMessageId: rowKey,
      anchorRowKey: rowKey,
      anchorIndex: 49,
      offset: -12,
    });
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Newest saved-position row",
            originRefId: "receipt-newest-saved",
          }),
        ],
        next: pairPosition(100),
        resumeCursor: pairCursor(104),
      },
      {
        result: "page",
        events: Array.from({ length: 50 }, (_, index) => {
          const id = 51 + index;
          return pairEvent({
            id,
            from: id === 99 ? CHAT_B : CHAT_A,
            to: id === 99 ? CHAT_A : CHAT_B,
            messageText:
              id === 99 ? "Saved position row" : `Older row ${String(id)}`,
            originRefId:
              id === 99 ? "receipt-saved-target" : `receipt-${String(id)}`,
          });
        }),
        next: pairPosition(50),
        resumeCursor: null,
      },
    ];
    setup(true, true);
    await reads(2);

    expect(screen.getByText("Saved position row")).toBeTruthy();
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairPosition(100),
    ]);
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("does not page backward for a saved following-end position", async () => {
    saveChatTabState({
      identity: SAVED_POSITION_IDENTITY,
      mode: "following-end",
      anchorMessageId: null,
      anchorRowKey: null,
      anchorIndex: null,
      offset: 0,
    });
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Following-end newest row",
            originRefId: "receipt-following-newest",
          }),
        ],
        next: pairPosition(100),
        resumeCursor: pairCursor(104),
      },
    ];
    // No list to report its start in view: only the saved position could ask.
    chatMessagesFixture.captureCallbacks = true;
    setup(true, true);
    await reads(1);

    expect(chatMessagesFixture.drawnRows).toBe(1);
    expect(pairReadFixture.requests).toHaveLength(1);
    expect(pairReadFixture.requests[0]?.before).toBeNull();
    // Older messages left to read are no reason to call the tab loading.
    expectNotice("");
  });

  it("reads only while the cloud vouches for the session, keeping drawn rows", async () => {
    pairReadFixture.pages = [onlyPage("Authorized pair page")];
    setup(true, false);
    expectUnavailable();
    expect(pairReadFixture.requests).toHaveLength(0);

    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
    await reads(1);
    expectBubble("Authorized pair page");
    expectNotice("");

    act(() =>
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
    );
    expectUnavailable();
    expectBubble("Authorized pair page");
  });

  it("keeps loading while the list of computers is not in, and reads once a host appears", async () => {
    pairReadFixture.pages = [onlyPage("Directory-resolved pair row")];
    configureFeed([], null, "host-a", false);
    const { handle, view } = setup(true, true);
    expectNotice("Loading this task's messages…");

    configureFeed([], [], "host-a", false);
    view.rerender(tile(handle));
    expectUnavailable();
    expect(pairReadFixture.requests).toHaveLength(0);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));
    await reads(1);
    expectBubble("Directory-resolved pair row");
  });

  it("stops saved-anchor paging after the reader moves during an older read", async () => {
    const savedRowKey = "agent-conversation:host-a:49";
    saveChatTabState({
      identity: SAVED_POSITION_IDENTITY,
      mode: "free-scrolling",
      anchorMessageId: savedRowKey,
      anchorRowKey: savedRowKey,
      anchorIndex: 49,
      offset: -12,
    });
    const olderPage = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Newest before saved anchor",
            originRefId: "receipt-saved-move-newest",
          }),
        ],
        next: pairPosition(100),
        resumeCursor: pairCursor(104),
      },
      olderPage.promise,
      {
        result: "page",
        events: [
          pairEvent({
            id: 49,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Page three saved anchor",
            originRefId: "receipt-saved-page-three",
          }),
        ],
        next: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    setup(true, true);
    await reads(2);
    const readerMoved = chatMessagesFixture.readerMoved;
    if (readerMoved === null)
      throw new Error("reader movement callback missing");

    act(() => readerMoved());
    await act(async () => {
      olderPage.resolve({
        result: "page",
        events: Array.from({ length: 50 }, (_, index) => {
          const id = 51 + index;
          return pairEvent({
            id,
            from: CHAT_A,
            to: CHAT_B,
            messageText: `Page two row ${String(id)}`,
            originRefId: `receipt-page-two-${String(id)}`,
          });
        }),
        next: pairPosition(50),
        resumeCursor: null,
      });
      await olderPage.promise;
    });

    expect(pairReadFixture.requests).toHaveLength(2);
    expect(pairReadFixture.requests[1]?.before).toEqual(pairPosition(100));
  });

  it("requests older history when the top stays visible until the relay client returns", async () => {
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Top-visible newest row",
            originRefId: "receipt-top-visible-newest",
          }),
        ],
        next: pairPosition(100),
        resumeCursor: pairCursor(104),
      },
      {
        result: "page",
        events: [
          pairEvent({
            id: 99,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Top-visible older row",
            originRefId: "receipt-top-visible-older",
          }),
        ],
        next: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = setup(true, true);
    await reads(1);
    expect(chatMessagesFixture.drawnRows).toBe(1);
    pairReadFixture.clientAvailable = false;
    view.rerender(tile(handle));

    reachFirstMessage();
    expect(pairReadFixture.requests).toHaveLength(1);

    pairReadFixture.clientAvailable = true;
    view.rerender(tile(handle));
    await reads(2);
    expect(pairReadFixture.requests[1]?.before).toEqual(pairPosition(100));
  });

  it("asks for a pending landing's page again once its relay returns, dropping the late one", async () => {
    useAgentConversationFocus
      .getState()
      .focus(NODE.id, "receipt-pending-target");
    const intermediatePage = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      {
        result: "page",
        events: Array.from({ length: 50 }, (_, index) => {
          const id = 51 + index;
          return pairEvent({
            id,
            from: CHAT_A,
            to: CHAT_B,
            messageText: `Recent row ${String(id)}`,
            originRefId: `receipt-${String(id)}`,
          });
        }),
        next: pairPosition(50),
        resumeCursor: pairCursor(100),
      },
      intermediatePage.promise,
      {
        result: "page",
        events: [
          pairEvent({
            id: 49,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Older pending landing",
            originRefId: "receipt-pending-target",
          }),
        ],
        next: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = setup(true, true);
    await reads(2);

    configureFeed([], null, "host-a", false);
    pairReadFixture.clientAvailable = false;
    view.rerender(tile(handle));
    await act(async () => {
      intermediatePage.resolve({
        result: "page",
        events: [
          pairEvent({
            id: 30,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Intermediate pending row",
            originRefId: "receipt-intermediate-pending",
          }),
        ],
        next: pairPosition(25),
        resumeCursor: null,
      });
      await intermediatePage.promise;
    });
    expect(screen.queryByTestId("agent-conversation-older")).toBeNull();
    expect(pairReadFixture.requests).toHaveLength(2);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    pairReadFixture.clientAvailable = true;
    view.rerender(tile(handle));

    await reads(3);
    expect(pairReadFixture.requests[2]?.before).toEqual(pairPosition(50));
    expect(screen.queryByTestId("agent-conversation-older")).toBeNull();
  });

  it("shows the first live message after an empty page without reopening", async () => {
    pairReadFixture.pages = [EMPTY_PAGE];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expectNotice("No messages between them yet.");

    act(() => feed.handlers.onEvent(liveMessage("First live row")));
    await settleLegendList();

    expectBubble("First live row");
    expectNotice("");
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("draws the whole feed's messages once every host has failed the pair read", async () => {
    pairReadFixture.pages = ["fail"];
    setup(true, true);
    await reads(1);

    await deliver(await wholeFeed(0), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expectNotice("");
  });

  it("follows empty pages without a scroll to the first message", async () => {
    pairReadFixture.pages = [
      emptyPageBefore(300),
      emptyPageBefore(200),
      onlyPage("First message"),
    ];
    setup(true, true);
    await reads(3);

    expectBubble("First message");
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairPosition(300),
      pairPosition(200),
    ]);
  });

  it("follows empty pages without a scroll to the end", async () => {
    const last = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [emptyPageBefore(300), last.promise];
    setup(true, true);
    await reads(2);
    expectNotice("Loading this task's messages…");

    await act(async () => {
      last.resolve(EMPTY_PAGE);
      await last.promise;
    });

    expectNotice("No messages between them yet.");
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("says there are no messages, once all are deleted, when the cloud has none that are older", async () => {
    const last = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      { ...pageAt([sent(101, "Deleted row")], 101), next: pairPosition(101) },
      last.promise,
    ];
    // No list to report its start in view: only a missing message asks.
    chatMessagesFixture.captureCallbacks = true;
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expect(chatMessagesFixture.drawnRows).toBe(1);
    expect(pairReadFixture.requests).toHaveLength(1);

    act(() => feed.handlers.onSnapshot([], 110, 105));
    await reads(2);
    expectNotice("Loading this task's messages…");
    await act(async () => {
      last.resolve(EMPTY_PAGE);
      await last.promise;
    });

    expectNotice("No messages between them yet.");
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("starts feed paging when the pair page leads no further back", async () => {
    pairReadFixture.pages = [emptyPageBefore(100), emptyPageBefore(100)];
    setup(true, true);
    await reads(2);
    await openedFeed(0);
    const whole = await wholeFeed(1);
    expect(whole.readSinceCursor()).toEqual(pairCursor(0));

    await deliver(whole, [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("shows the whole feed's messages when the cloud refuses the pairs", async () => {
    await deliver(await refusedToFeed(), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expectNotice("");
  });

  it("reads ten chats a side by pages, never opening the whole feed", async () => {
    pairReadFixture.pages = Array.from({ length: 4 }, () =>
      onlyPage("Pair page row"),
    );
    setupWithThreads(9);
    await reads(4);

    const feed = await openedFeed(0);

    expectBubble("Pair page row");
    expect(pairReadFixture.requests).toHaveLength(4);
    // The pair's own tail, from where its pages left it.
    expect(feed.readSinceCursor()).toEqual(pairCursor(101));
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("shows the whole feed's messages for eleven chats a side, sending no pair read", async () => {
    setupWithThreads(10);

    await deliver(await wholeFeed(0), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expect(pairReadFixture.requests).toHaveLength(0);
  });

  it("reads feed pages for a thread that is found later", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    const { handle } = setup(true, true);
    await reads(1);
    await wholeFeed(0);

    const row = pairEvent({
      id: 120,
      from: `${CHAT_B}-thread-0`,
      to: CHAT_A,
      messageText: "From the later thread",
      originRefId: "receipt-later-thread",
    });
    feedReadFixture.pages = [feedPageAt([row], 120, null)];
    act(() => addThreads(handle, 1));
    const replacement = await wholeFeed(1);

    expectBubble("From the later thread");
    expect(pairReadFixture.requests).toHaveLength(1);
    expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
    expect(replacement.readSinceCursor()).toEqual(pairCursor(120));
    expect(feedReadFixture.requests.map(({ cursor }) => cursor)).toEqual([
      null,
      null,
    ]);
  });

  it("returns to the empty notice when a reconnecting empty feed goes live", async () => {
    const feed = await refusedToFeed();
    expectNotice("No messages between them yet.");

    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    act(() => feed.handlers.onStatus("live"));
    expectNotice("No messages between them yet.");
  });

  it("keeps caught-up rows visible through relay loss and recovery", async () => {
    const feed = await refusedToFeed();
    await deliver(feed, [liveMessage("Existing row")]);
    expectNotice("");
    expectBubble("Existing row");

    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    expectBubble("Existing row");
    act(() => feed.handlers.onStatus("live"));
    expectNotice("");
    expectBubble("Existing row");
  });

  it("keeps replayed rows through a reconnect before the tail catches up", async () => {
    const feed = await refusedToFeed();
    act(() => feed.handlers.onSnapshot([liveMessage("Arriving row")], 1, 1));
    await publish();
    expectBubble("Arriving row");
    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    act(() => feed.handlers.onStatus("live"));
    expectNotice("");
    act(() => feed.handlers.onCaughtUp(null, 1));
    await publish();
    expectNotice("");
    expectBubble("Arriving row");
  });

  it("shows caught-up rows after an unreachable relay fails over", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    const first = await refusedToFeed();
    act(() => first.handlers.onStatus("unreachable"));
    const failover = await wholeFeed(1);
    expect(failover.hostId).toBe("host-b");
    act(() => failover.handlers.onStatus("live"));
    await deliver(failover, [liveMessage("Failover row")]);

    expectNotice("");
    expectBubble("Failover row");
  });

  it("shows the first live message after an empty catch-up without reopening", async () => {
    const feed = await refusedToFeed();
    await deliver(feed, []);
    expectNotice("No messages between them yet.");

    act(() => feed.handlers.onEvent(liveMessage("First live row")));
    await publish();

    expectNotice("");
    expectBubble("First live row");
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("keeps the generic chat empty state absent while the first feed page loads", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    feedReadFixture.pages = [
      deferred<HostCommunicationGraphFeedPageResponseV10>().promise,
    ];
    setup(true, true);
    await reads(1);

    expectNotice("Loading this task's messages…");
    expect(screen.queryByText("Start the conversation")).toBeNull();
    expect(screen.queryByText("Send a message to get started.")).toBeNull();
  });

  it("moves the whole feed off a pool that cannot relay once a computer can", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    configureFeed([], [], POOL_HOST_ID, false);
    const { handle, view } = setup(true, true);
    await reads(1);
    const pool = await wholeFeed(0);
    expect(pool.hostId).toBe(POOL_HOST_ID);
    act(() => pool.handlers.onStatus("unsupported"));
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(1);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));
    const computer = await wholeFeed(1);
    act(() => computer.handlers.onStatus("live"));
    await deliver(computer, [liveMessage("Recovered row")]);

    expectNotice("");
    expectBubble("Recovered row");
  });

  it("shows unavailable once the whole feed's only computer cannot be reached", async () => {
    const feed = await refusedToFeed();
    await deliver(feed, [liveMessage("Existing row")]);

    act(() => feed.handlers.onStatus("unreachable"));

    expectUnavailable();
    expectBubble("Existing row");
  });

  it("shows unavailable when the whole feed cannot be opened", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    configureFeed([], [], POOL_HOST_ID, true);
    setup(true, true);
    await reads(1);

    expectUnavailable();
  });

  it("moves to another computer's feed when one never comes through, and draws the held row", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = unevenReads([sent(99, "Placed row")], null);
    setupWithThreads(9);
    await reads(4);
    const first = await openedFeed(0);
    act(() => first.handlers.onStatus("reconnecting"));
    expectUnavailable();
    expect(screen.queryByText("Held row")).toBeNull();

    await advanceLegendListTime(15_000);
    const second = await openedFeed(1);
    expect(second.hostId).toBe("host-b");
    act(() => {
      second.handlers.onStatus("live");
      second.handlers.onCaughtUp(null, 102);
    });
    await settleLegendList();

    expect(screen.getByText("Held row")).toBeTruthy();
    expectNotice("");
  });

  it("says the messages can't be loaded while the only computer's feed reconnects with a row held back", async () => {
    pairReadFixture.pages = unevenReads([sent(99, "Placed row")], null);
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    expectNotice("");

    act(() => feed.handlers.onStatus("reconnecting"));
    await advanceLegendListTime(15_000);
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(1);
    act(() => {
      feed.handlers.onStatus("live");
      feed.handlers.onCaughtUp(null, 102);
    });
    await settleLegendList();

    expectNotice("");
    expect(screen.getByText("Held row")).toBeTruthy();
  });

  it("hides the drawn rows once the cloud forbids the feed, keeping a team environment's", async () => {
    armFixture.events = [sent(60, "Environment row")];
    pairReadFixture.pages = [onlyPage("Page row")];
    const { handle } = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expect(screen.getByText("Page row")).toBeTruthy();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();
    expect(screen.queryByText("Page row")).toBeNull();
    expect(screen.getByText("Environment row")).toBeTruthy();
    expectNotice(UNAVAILABLE_NOTICE);

    act(() => addThreads(handle, 1));
    await settleLegendList();

    expect(screen.queryByText("Page row")).toBeNull();
    expect(screen.getByText("Environment row")).toBeTruthy();
    expect(pairReadFixture.requests).toHaveLength(1);
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("follows empty pages only once the tab is shown", async () => {
    pairReadFixture.pages = [emptyPageBefore(300), onlyPage("First message")];
    const handle = openTask(true);
    const view = render(tabTile(handle, false));
    await reads(1);
    expect(pairReadFixture.requests).toHaveLength(1);

    view.rerender(tabTile(handle, true));
    await reads(2);

    expectBubble("First message");
  });

  it("asks for no older page while the replay can still bring the first row", async () => {
    pairReadFixture.pages = unevenReads([], pairPosition(50));
    // No list to report its start in view: only a missing message could ask.
    chatMessagesFixture.captureCallbacks = true;
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    expect(pairReadFixture.requests).toHaveLength(4);
    expectNotice("Loading this task's messages…");

    await catchUp(feed, 102);

    expect(chatMessagesFixture.drawnRows).toBe(1);
    expect(pairReadFixture.requests).toHaveLength(4);
  });

  it("asks for an older page for a reader at the top while the replay runs", async () => {
    pairReadFixture.pages = unevenReads(
      [sent(99, "Placed row")],
      pairPosition(50),
    );
    chatMessagesFixture.captureCallbacks = true;
    setupWithThreads(9);
    await reads(4);
    await openedFeed(0);

    reachFirstMessage();
    await reads(5);

    expect(pairReadFixture.requests[4]?.before).toEqual(pairPosition(50));
  });

  it("asks for no older page for a landing the replay holds back, until it stalls", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, "receipt-102");
    pairReadFixture.pages = unevenReads(
      [sent(99, "Placed row")],
      pairPosition(50),
    );
    chatMessagesFixture.captureCallbacks = true;
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    expect(pairReadFixture.requests).toHaveLength(4);

    act(() => feed.handlers.onStatus("reconnecting"));
    await reads(5);

    expect(pairReadFixture.requests[4]?.before).toEqual(pairPosition(50));
  });

  describe.each([
    {
      opened: "at an older message",
      prepare: () => {
        useAgentConversationFocus.getState().focus(NODE.id, "receipt-7");
      },
      reach: () => undefined,
    },
    {
      opened: "at a saved place",
      prepare: () => {
        const rowKey = "agent-conversation:host-a:7";
        saveChatTabState({
          identity: SAVED_POSITION_IDENTITY,
          mode: "free-scrolling",
          anchorMessageId: rowKey,
          anchorRowKey: rowKey,
          anchorIndex: 0,
          offset: 0,
        });
      },
      reach: () => undefined,
    },
    {
      opened: "with the reader at the top",
      prepare: () => undefined,
      reach: () => {
        reachFirstMessage();
      },
    },
  ])("a tab $opened, hidden while a page is out", ({ prepare, reach }) => {
    it("asks for nothing more while hidden, and then reads on from that page", async () => {
      prepare();
      const older = deferred<PairReadPageFixture>();
      pairReadFixture.pages = [
        { ...pageAt([sent(104, "Newest row")], 104), next: pairPosition(100) },
        older.promise,
        onlyPage("Newest row"),
      ];
      chatMessagesFixture.captureCallbacks = true;
      const handle = openTask(true);
      const view = render(tabTile(handle, true));
      await reads(1);
      reach();
      await reads(2);

      view.rerender(tabTile(handle, false));
      await act(async () => {
        older.resolve(emptyPageBefore(80));
        await older.promise;
      });
      await settleLegendList();
      expect(pairReadFixture.requests).toHaveLength(2);

      view.rerender(tabTile(handle, true));
      await reads(3);

      expect(pairReadFixture.requests[2]?.before).toEqual(pairPosition(80));
    });
  });

  /** Forty messages, `Row 60` to `Row 99`: more than the list shows. */
  const MANY_ROWS = Array.from({ length: 40 }, (_, index) =>
    sent(60 + index, `Row ${String(60 + index)}`),
  );

  it("orders a same-time tie with an arm's message by event id", async () => {
    armFixture.events = [
      {
        ...sent(1, "Lower event id"),
        originHostId: "host-z",
        originSequence: 2,
        capturedAt: 5_000,
      },
    ];
    pairReadFixture.pages = [
      pageAt(
        [
          {
            ...sent(2, "Higher event id"),
            originHostId: "host-a",
            originSequence: 1,
            capturedAt: 5_000,
          },
        ],
        2,
      ),
    ];
    setup(true, true);
    await reads(1);

    expect(rowTop("Lower event id")).toBeLessThan(rowTop("Higher event id"));
  });

  it("keeps a reader's row in a team environment's messages when the cloud forbids the feed", async () => {
    armFixture.events = MANY_ROWS;
    pairReadFixture.pages = [onlyPage("Page row")];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    readUpFrom("Page row", 900);
    await settleLegendList();
    const top = rowTop("Row 89");

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expect(screen.queryByText("Page row")).toBeNull();
    expect(rowTop("Row 89")).toBe(top);
  });

  it.each([
    {
      from: "the pair's pages",
      arm: [],
      page: () => pageAt(MANY_ROWS, 99),
      last: "Row 99",
    },
    {
      from: "a team environment",
      arm: MANY_ROWS,
      page: () => onlyPage("Page row"),
      last: "Page row",
    },
  ])(
    "keeps the reader's row among messages from $from when a thread is found later, with one feed for each read",
    async ({ arm, page, last }) => {
      armFixture.events = arm;
      pairReadFixture.pages = [page(), page()];
      const { handle } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      readUpFrom(last, 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      act(() => addThreads(handle, 1));
      await reads(2);
      await openedFeed(1);
      await settleLegendList();

      expect(rowTop("Row 89")).toBe(top);
      expect(openerCalls.calls).toHaveLength(2);
    },
  );

  it("keeps the list of a reader on an older page, asking for no page of it, until a later thread's newest page is in, and reads back to their row", async () => {
    const newest: PairReadPageFixture = {
      ...pageAt(MANY_ROWS, 99),
      next: pairPosition(60),
    };
    const older = pageAt(
      Array.from({ length: 40 }, (_, index) =>
        sent(20 + index, `Row ${String(20 + index)}`),
      ),
      99,
    );
    const replacement = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      newest,
      { ...older, next: pairPosition(20) },
      replacement.promise,
      older,
    ];
    const { handle } = setup(true, true);
    await reads(1);
    await openedFeed(0);
    // To the top, which asks for the older page, then on into its rows.
    readUpFrom("Row 99", 3000);
    await settleLegendList();
    await reads(2);
    readUpFrom("Row 60", 900);
    await settleLegendList();
    const top = rowTop("Row 50");

    act(() => addThreads(handle, 1));
    await reads(3);
    expect(rowTop("Row 50")).toBe(top);
    expectNotice("");
    // To the first row of the list there still is, and back to another row.
    readUpFrom("Row 50", 3000);
    await settleLegendList();
    expect(screen.getByText("Row 20")).toBeTruthy();
    expect(screen.queryByTestId("agent-conversation-older")).toBeNull();
    expect(pairReadFixture.requests).toHaveLength(3);
    readUpFrom("Row 20", -2520);
    await settleLegendList();
    const back = rowTop("Row 50");
    expect(back).not.toBe(top);

    await act(async () => {
      replacement.resolve(newest);
      await replacement.promise;
    });
    await reads(4);
    await settleLegendList();

    expect(rowTop("Row 50")).toBe(back);
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairPosition(60),
      null,
      pairPosition(60),
    ]);
  });

  it.each([
    { beside: "nothing else", arm: [] },
    {
      beside: "a team environment's message",
      arm: [sent(10, "Environment row")],
    },
  ])(
    "keeps the reader's row from before the first page, with $beside in the tab",
    async ({ arm }) => {
      armFixture.events = arm;
      await holdInSharedFeed(MANY_ROWS);
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT);
      const handle = openTask(true);
      render(tile(handle));
      await settleLegendList();
      readUpFrom("Row 99", 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      pairReadFixture.pages = [pageAt(MANY_ROWS, 99)];
      act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
      await reads(1);
      await openedFeed(0);
      await settleLegendList();

      expect(rowTop("Row 89")).toBe(top);
    },
  );

  it("stays loading over a team environment's message until the first page is in", async () => {
    armFixture.events = [sent(10, "Environment row")];
    pairReadFixture.pages = [deferred<PairReadPageFixture>().promise];
    setup(true, true);
    await reads(1);

    expect(screen.getByText("Environment row")).toBeTruthy();
    expectNotice("Loading this task's messages…");
  });
});
