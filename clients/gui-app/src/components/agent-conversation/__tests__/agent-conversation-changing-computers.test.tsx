import { act, render, screen, type RenderResult } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  feedConfiguration,
  openerCalls,
  type PairReadPageFixture,
  type PairReadAnswerFixture,
  type PairReadQueued,
  pairReadFixture,
  forbidden,
  configureFeed,
  tabTile,
  tile,
  openTask,
  setup,
  setupWithThreads,
  sent,
  pageAt,
  holdInSharedFeed,
  reads,
  openedFeed,
  wholeFeed,
  publish,
  endStreams,
  expectNotice,
  onlyPage,
  emptyPageBefore,
  liveMessage,
  REFUSED_PAIRS,
  expectUnavailable,
  expectBubble,
  catchUp,
  relist,
  failRead,
  deliver,
} from "./agent-conversation-tab-test-support";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  deferred,
  pairCursor,
  pairPosition,
  type Deferred,
} from "./pair-read-fixtures";

describe("a conversation read through changing computers", () => {
  it("draws the messages through the next host when one host's read fails", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["fail", onlyPage("Failover row")];
    setup(true, true);
    await reads(2);

    expectBubble("Failover row");
    expectNotice("");
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
  });

  it("draws the messages through the next host when the first still serves the older page", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["outdated", onlyPage("Failover row")];
    setup(true, true);
    await reads(2);
    const feed = await openedFeed(0);

    expectBubble("Failover row");
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    // The pair's own tail, from where its page left it.
    expect(feed.readSinceCursor()).toEqual(pairCursor(101));
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("shows the whole feed's messages when every host still serves the older page", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["outdated", "outdated"];
    setup(true, true);
    await reads(2);

    await deliver(await wholeFeed(0), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
  });

  it("keeps the drawn rows while the whole feed loads after every host's feed has failed", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = [onlyPage("Drawn row")];
    setup(true, true);
    await reads(1);
    const first = await openedFeed(0);
    act(() => first.handlers.onStatus("unreachable"));
    const second = await openedFeed(1);
    expect(second.hostId).toBe("host-b");

    act(() => second.handlers.onStatus("unreachable"));
    const whole = await wholeFeed(2);
    await publish();
    expectNotice("Loading this task's messages…");
    expectBubble("Drawn row");

    act(() => {
      whole.handlers.onSnapshot([liveMessage("Whole feed row")], 110, null);
      whole.handlers.onCaughtUp(null, 110);
    });
    await publish();

    expectNotice("");
    expect(screen.getByText("Whole feed row")).toBeTruthy();
    expect(screen.queryByText("Drawn row")).toBeNull();
  });

  it("asks no other host and opens no feed once the cloud forbids the read", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["denied"];
    setup(true, true);
    await reads(1);

    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    expect(openerCalls.calls).toHaveLength(0);
  });

  it("stays off the whole feed when the forbidding host leaves after one failed", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["fail", "denied"];
    const { handle, view } = setup(true, true);
    await reads(2);
    expectUnavailable();

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));

    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    expect(openerCalls.calls).toHaveLength(0);
  });

  it("asks no other host after an unavailable answer", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = [REFUSED_PAIRS];
    setup(true, true);

    await reads(1);
    await openedFeed(0);

    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
  });

  /**
   * The tab's pages drew row `id` and `others`, and an older read handed them
   * over.
   */
  async function handedOver(
    id: number,
    others: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  ): Promise<{
    readonly whole: CommGraphCloudSubscriptionRequest;
    readonly handle: OpenEpicStoreHandle;
    readonly view: RenderResult;
  }> {
    pairReadFixture.pages = [
      {
        ...pageAt([sent(id, "Handed row"), ...others], id),
        next: pairPosition(2),
      },
      REFUSED_PAIRS,
    ];
    const { handle, view } = setup(true, true);
    // The list reports its start in view once it has settled.
    await reads(1);
    await reads(2);
    const whole = await wholeFeed(1);
    await publish();
    expect(screen.getByText("Handed row")).toBeTruthy();
    return { whole, handle, view };
  }

  it("drops a handed-over row below a deletion boundary before any catch-up", async () => {
    const { whole } = await handedOver(6, [sent(12, "Later row")]);

    act(() => whole.handlers.onSnapshot([], 9, 7));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
    expect(screen.getByText("Later row")).toBeTruthy();
  });

  it("drops a handed-over row the feed has come past without, for good", async () => {
    const { whole } = await handedOver(8, []);

    await catchUp(whole, 9);
    expect(screen.queryByText("Handed row")).toBeNull();
    act(() => whole.handlers.onStatus("reconnecting"));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
  });

  it("keeps a handed-over row until the feed has come past it", async () => {
    const { whole } = await handedOver(12, []);

    await catchUp(whole, 9);
    expect(screen.getByText("Handed row")).toBeTruthy();
    await catchUp(whole, 12);

    expect(screen.queryByText("Handed row")).toBeNull();
  });

  /** A pair tab with its feed open and an older page still out. */
  async function olderPageOut() {
    await holdInSharedFeed([sent(50, "Shared row")]);
    const older = deferred<PairReadAnswerFixture>();
    pairReadFixture.pages = [
      { ...pageAt([sent(101, "Page row")], 101), next: pairPosition(100) },
      older.promise,
    ];
    setup(true, true);
    // The list reports its start in view once it has settled.
    await reads(1);
    await reads(2);
    const feed = await openedFeed(0);
    return { older, feed };
  }

  function expectNoViewerMessages(): void {
    expect(screen.queryByText("Page row")).toBeNull();
    expect(screen.queryByText("Shared row")).toBeNull();
    expectUnavailable();
  }

  it.each(["the page's answer", "the feed's denial"] as const)(
    "is denied when a page answers unavailable and the feed reports a denial together, %s first",
    async (first) => {
      const { older, feed } = await olderPageOut();

      await act(async () => {
        if (first === "the feed's denial") feed.handlers.onStatus("denied");
        older.resolve(REFUSED_PAIRS);
        // The answer is acted on here, before React draws what it says.
        await vi.advanceTimersByTimeAsync(0);
        if (first === "the page's answer") feed.handlers.onStatus("denied");
      });
      await settleLegendList();

      expectNoViewerMessages();
    },
  );

  it("does not hear a denial from a feed whose turn is over", async () => {
    const { older, feed } = await olderPageOut();
    await act(async () => {
      older.resolve(REFUSED_PAIRS);
      await older.promise;
    });
    await openedFeed(1);
    expect(screen.getByText("Page row")).toBeTruthy();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expect(screen.getByText("Page row")).toBeTruthy();
  });

  it("says the messages can't be loaded while the only computer's feed reconnects, however long, and keeps its relay", async () => {
    pairReadFixture.pages = [
      pageAt([sent(99, "Placed row")], 100),
      pageAt([], 100),
      pageAt([], 100),
      pageAt([], 100),
    ];
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    await catchUp(feed, 100);
    expectNotice("");

    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    expect(screen.getByText("Placed row")).toBeTruthy();
    await advanceLegendListTime(60_000);

    expect(openerCalls.calls).toHaveLength(1);
    expect(pairReadFixture.requests).toHaveLength(4);
    act(() => feed.handlers.onStatus("live"));
    expectNotice("");
  });

  function twoComputers(): void {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
  }

  it("gives each of two computers 15 seconds while its feed reconnects, pages and all", async () => {
    twoComputers();
    pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
    setup(true, true);
    await reads(1);
    const first = await openedFeed(0);

    act(() => first.handlers.onStatus("reconnecting"));
    await advanceLegendListTime(14_999);
    expect(openerCalls.calls).toHaveLength(1);
    await advanceLegendListTime(1);
    const second = await openedFeed(1);
    expect(second.readSinceCursor()).toEqual(pairCursor(101));
    act(() => second.handlers.onStatus("reconnecting"));
    await advanceLegendListTime(15_000);
    const third = await openedFeed(2);

    expect(openerCalls.calls.map((call) => call.hostId)).toEqual([
      "host-a",
      "host-b",
      "host-a",
    ]);
    expect(third.readSinceCursor()).toEqual(pairCursor(101));
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    expect(screen.getByText("Page row")).toBeTruthy();
  });

  it("keeps its computer once the tab is hidden while the feed reconnects", async () => {
    twoComputers();
    pairReadFixture.pages = [onlyPage("Page row")];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    const feed = await openedFeed(0);
    act(() => feed.handlers.onStatus("reconnecting"));

    view.rerender(tabTile(handle, false));
    await advanceLegendListTime(60_000);

    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
  });

  describe("while nobody is known to be there to take over", () => {
    /** A's first page in and its feed open, in a task whose chats are all B's. */
    async function readThroughA(queued: ReadonlyArray<PairReadQueued>) {
      configureFeed(["host-b"], ["host-a", "host-b"], "host-a", false);
      pairReadFixture.pages = [...queued];
      const rendered = setup(true, true);
      await reads(queued.length);
      await openedFeed(0);
      return rendered;
    }

    /** The computers of the task's chats are all there is to go by. */
    function forgetDirectory(
      handle: OpenEpicStoreHandle,
      view: RenderResult,
    ): void {
      configureFeed(["host-b"], undefined, "host-a", false);
      view.rerender(tile(handle));
    }

    function expectReadThroughAOnly(): void {
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(openerCalls.closes[0]).not.toHaveBeenCalled();
      expect(openerCalls.calls.map((call) => call.hostId)).toEqual(["host-a"]);
      expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    }

    it.each([
      { others: "B's chats", hostIds: ["host-b"], servedBy: "host-a" },
      { others: "no chats", hostIds: [], servedBy: "host-a" },
      { others: "the cloud", hostIds: [], servedBy: POOL_HOST_ID },
    ])(
      "leaves A its feed while the directory is unknown and $others are there to go by, and once it is back",
      async ({ hostIds, servedBy }) => {
        const { handle, view } = await readThroughA([onlyPage("Row from A")]);

        configureFeed(hostIds, undefined, servedBy, false);
        view.rerender(tile(handle));
        await settleLegendList();
        expectReadThroughAOnly();

        configureFeed(hostIds, ["host-a", "host-b"], servedBy, false);
        view.rerender(tile(handle));
        await settleLegendList();
        expectReadThroughAOnly();
      },
    );

    /** Nobody listed can be dialled, and the task's chats name no computer. */
    function restartAll(handle: OpenEpicStoreHandle, view: RenderResult): void {
      feedConfiguration.hostIds = [];
      feedConfiguration.offlineHostIds = ["host-a", "host-b"];
      view.rerender(tile(handle));
    }

    it("leaves A its feed when the directory lists nobody to dial, with B's chats to go by", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);

      feedConfiguration.offlineHostIds = ["host-a", "host-b"];
      view.rerender(tile(handle));
      await settleLegendList();

      expectReadThroughAOnly();
    });

    it("keeps to A while it restarts, without the whole feed when that ends A's own, and goes on once A is back", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);

      restartAll(handle, view);
      await settleLegendList();
      expectReadThroughAOnly();
      expectNotice("");

      endStreams();
      await settleLegendList();
      expectUnavailable();
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(openerCalls.calls).toHaveLength(1);

      feedConfiguration.offlineHostIds = ["host-b"];
      view.rerender(tile(handle));
      const back = await openedFeed(1);
      expect(back.hostId).toBe("host-a");
      expect(back.readSinceCursor()).toEqual(pairCursor(101));
      expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    });

    it.each([
      { when: "the directory is unknown", lose: forgetDirectory },
      { when: "A restarts", lose: restartAll },
    ])("lets A finish an older read while $when", async ({ lose }) => {
      const older = deferred<PairReadPageFixture>();
      const { handle, view } = await readThroughA([
        emptyPageBefore(100),
        older.promise,
      ]);

      lose(handle, view);
      await settleLegendList();
      expect(pairReadFixture.signals[1]?.aborted).toBe(false);
      await act(async () => {
        older.resolve(onlyPage("Older row from A"));
        await older.promise;
      });
      await settleLegendList();

      expect(screen.getByText("Older row from A")).toBeTruthy();
      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
    });

    it("goes on through B, from where A left off, once the directory lists it without A", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);
      forgetDirectory(handle, view);

      configureFeed(["host-b"], ["host-b"], "host-a", false);
      view.rerender(tile(handle));
      const feed = await openedFeed(1);

      expect(feed.hostId).toBe("host-b");
      expect(feed.readSinceCursor()).toEqual(pairCursor(101));
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    });

    /**
     * B's page, drawn while the directory is unknown, and then A is listed first.
     * Its page is out.
     */
    async function listedAfterB(teamHostIds: ReadonlyArray<string>) {
      const fromA = deferred<PairReadPageFixture>();
      configureFeed(["host-b"], undefined, "host-a", false);
      pairReadFixture.pages = [onlyPage("Row from B"), fromA.promise];
      const { handle, view } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      expect(pairReadFixture.askedHosts).toEqual(["host-b"]);

      configureFeed(["host-b"], ["host-a", "host-b"], "host-a", false);
      feedConfiguration.teamHostIds = teamHostIds;
      view.rerender(tile(handle));
      await reads(2);
      expect(pairReadFixture.askedHosts).toEqual(["host-b", "host-a"]);
      expect(pairReadFixture.requests[1]?.before).toBeNull();
      expect(screen.getByText("Row from B")).toBeTruthy();
      return async (page: PairReadPageFixture) => {
        await act(async () => {
          fromA.resolve(page);
          await fromA.promise;
        });
        const feed = await openedFeed(1);
        await settleLegendList();
        return feed;
      };
    }

    it("begins with B from the task's chats, the person's own, and shows its row until A, listed first, has brought its newest page", async () => {
      const answerFromA = await listedAfterB([]);
      const feed = await answerFromA(pageAt([sent(102, "Row from A")], 102));

      expect(feed.readSinceCursor()).toEqual(pairCursor(102));
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(screen.queryByText("Row from B")).toBeNull();
    });

    it("begins with B from the task's chats, a team's, and keeps its row beside the newest page of A, listed first", async () => {
      const answerFromA = await listedAfterB(["host-b"]);
      const feed = await answerFromA(pageAt([sent(80, "Row from A")], 80));

      expect(feed.readSinceCursor()).toEqual(pairCursor(80));
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(screen.getByText("Row from B")).toBeTruthy();
    });

    it("asks a computer that failed again once it has been offline and is back", async () => {
      pairReadFixture.pages = ["fail", "fail", onlyPage("Row once back")];
      const { handle, view } = setup(true, true);
      await reads(1);

      feedConfiguration.offlineHostIds = ["host-a"];
      view.rerender(tile(handle));
      await reads(2);
      feedConfiguration.offlineHostIds = [];
      view.rerender(tile(handle));
      await reads(3);

      expect(screen.getByText("Row once back")).toBeTruthy();
    });
  });

  describe("a team's computer replaced by one of the person's own", () => {
    /** A, the team's, has answered `queued`, and then only B is listed. */
    async function replaceA(queued: ReadonlyArray<PairReadQueued>) {
      feedConfiguration.teamHostIds = ["host-a"];
      pairReadFixture.pages = [...queued, pageAt([sent(80, "Row from B")], 80)];
      const { handle, view } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      await reads(queued.length);
      relist(handle, view, ["host-b"]);
      await reads(queued.length + 1);
      return openedFeed(1);
    }

    it("reads B's newest page and follows B from there, with nothing of A's place", async () => {
      const feed = await replaceA([onlyPage("Row from A")]);

      expect(pairReadFixture.requests[1]?.before).toBeNull();
      expect(feed.hostId).toBe("host-b");
      expect(feed.readSinceCursor()).toEqual(pairCursor(80));
      act(() => feed.handlers.onEvent(sent(90, "Later row from B")));
      await settleLegendList();
      for (const row of ["Row from A", "Row from B", "Later row from B"]) {
        expect(screen.getByText(row)).toBeTruthy();
      }
    });

    it("stops the older page A still had out, and draws nothing of it", async () => {
      const older = deferred<PairReadPageFixture>();
      await replaceA([
        { ...onlyPage("Row from A"), next: pairPosition(100) },
        older.promise,
      ]);

      expect(pairReadFixture.signals[1]?.aborted).toBe(true);
      await act(async () => {
        older.resolve(pageAt([sent(70, "Late row from A")], 101));
        await older.promise;
      });
      await settleLegendList();

      expect(screen.getByText("Row from B")).toBeTruthy();
      expect(screen.queryByText("Late row from A")).toBeNull();
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-a",
        "host-b",
      ]);
    });
  });

  it("goes on through the cloud, from where it was, when its computer goes offline", async () => {
    pairReadFixture.pages = [onlyPage("Row from A")];
    const { handle, view } = setup(true, true);
    await reads(1);
    await openedFeed(0);

    configureFeed(["host-a"], ["host-a"], POOL_HOST_ID, false);
    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));
    const feed = await openedFeed(1);

    expect(feed.hostId).toBe(POOL_HOST_ID);
    expect(feed.readSinceCursor()).toEqual(pairCursor(101));
    expect(screen.getByText("Row from A")).toBeTruthy();
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
  });

  it("asks a computer that left and came back again, once, after the other fails", async () => {
    twoComputers();
    const fromB = deferred<PairReadPageFixture>();
    const fromA = deferred<PairReadPageFixture>();
    pairReadFixture.pages = ["fail", fromB.promise, fromA.promise];
    const { handle, view } = setup(true, true);
    await reads(2);

    relist(handle, view, ["host-b"]);
    relist(handle, view, ["host-a", "host-b"]);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    await failRead(fromB);
    await reads(3);
    expectNotice("Loading this task's messages…");
    expect(openerCalls.calls).toHaveLength(0);
    await failRead(fromA);
    await openedFeed(0);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b", "host-a"]);
  });

  it("asks both computers once more when each has left and come back, and then stops", async () => {
    twoComputers();
    const firstFromB = deferred<PairReadPageFixture>();
    const fromA = deferred<PairReadPageFixture>();
    const secondFromB = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      "fail",
      firstFromB.promise,
      fromA.promise,
      secondFromB.promise,
    ];
    const { handle, view } = setup(true, true);
    await reads(2);

    relist(handle, view, ["host-b"]);
    relist(handle, view, ["host-a", "host-b"]);
    relist(handle, view, ["host-a"]);
    await reads(3);
    relist(handle, view, ["host-a", "host-b"]);
    // What the turn that is over still says is not heard.
    await failRead(firstFromB);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b", "host-a"]);
    expect(openerCalls.calls).toHaveLength(0);
    await failRead(fromA);
    await reads(4);
    await failRead(secondFromB);
    await openedFeed(0);

    expect(pairReadFixture.askedHosts).toEqual([
      "host-a",
      "host-b",
      "host-a",
      "host-b",
    ]);
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("has no relay while hidden with nothing out", async () => {
    pairReadFixture.pages = [onlyPage("Page row"), onlyPage("Page row")];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    view.rerender(tabTile(handle, false));

    configureFeed(["host-b"], ["host-b"], "host-a", false);
    // Another feed, so its turn shows as a read.
    feedConfiguration.teamHostIds = ["host-b"];
    view.rerender(tabTile(handle, false));
    await settleLegendList();
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);

    view.rerender(tabTile(handle, true));
    await reads(2);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
  });

  it("drops a handed-over row once a newer version has come without it", async () => {
    const { whole } = await handedOver(8, []);

    act(() => whole.handlers.onSnapshot([sent(9, "Newer row")], 9, null));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
    expect(screen.getByText("Newer row")).toBeTruthy();
  });

  it("keeps a handed-over row while its own version is still coming", async () => {
    const { whole } = await handedOver(9, []);

    act(() =>
      whole.handlers.onEvent({
        ...sent(11, "Same version row"),
        ingestVersion: 9,
      }),
    );
    await publish();
    expect(screen.getByText("Handed row")).toBeTruthy();
    act(() => whole.handlers.onEvent(sent(12, "Next version row")));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
  });

  describe("a turn that is over, before the tab is drawn again", () => {
    /** Two computers, an older page out with A, whose feed is open. */
    async function olderPageOutWithA() {
      twoComputers();
      const older = deferred<PairReadAnswerFixture>();
      pairReadFixture.pages = [
        { ...pageAt([sent(101, "Page row")], 101), next: pairPosition(100) },
        older.promise,
        deferred<PairReadAnswerFixture>().promise,
      ];
      setup(true, true);
      await reads(1);
      await reads(2);
      const first = await openedFeed(0);
      return { older, first };
    }

    it.each([
      {
        name: "rows",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.resolve({ ...pageAt([sent(60, "Late row")], 101) });
        },
      },
      {
        name: "a rejection",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.reject(new Error("pair read unavailable"));
        },
      },
      {
        name: "unavailable",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.resolve(REFUSED_PAIRS);
        },
      },
      {
        name: "a denial",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.reject(forbidden());
        },
      },
    ])(
      "stays on its pages when A then answers its older page with $name",
      async ({ arrive }) => {
        const { older, first } = await olderPageOutWithA();

        await act(async () => {
          first.handlers.onStatus("unreachable");
          arrive(older);
          await vi.advanceTimersByTimeAsync(0);
        });
        await reads(3);
        await openedFeed(1);

        expect(screen.getByText("Page row")).toBeTruthy();
        expect(screen.queryByText("Late row")).toBeNull();
        expectNotice("");
        expect(openerCalls.calls.map((call) => call.hostId)).toEqual([
          "host-a",
          "host-b",
        ]);
        expect(pairReadFixture.askedHosts).toEqual([
          "host-a",
          "host-a",
          "host-b",
        ]);
      },
    );

    it("stops A's request and closes A's feed in the call that ends the turn, once", async () => {
      const { first } = await olderPageOutWithA();

      act(() => {
        first.handlers.onStatus("unreachable");
        expect(pairReadFixture.signals[1]?.aborted).toBe(true);
        expect(openerCalls.closes[0]).toHaveBeenCalledTimes(1);
      });
      await reads(3);

      expect(openerCalls.closes[0]).toHaveBeenCalledTimes(1);
    });

    it("closes a feed that ends its turn while it is being opened, once", async () => {
      twoComputers();
      feedConfiguration.endsAsOpened = "host-a";
      pairReadFixture.pages = [onlyPage("Page row")];
      setup(true, true);
      await reads(1);
      await openedFeed(1);
      await settleLegendList();

      expect(openerCalls.calls.map((call) => call.hostId)).toEqual([
        "host-a",
        "host-b",
      ]);
      expect(openerCalls.closes[0]).toHaveBeenCalledTimes(1);
      expect(openerCalls.closes[1]).not.toHaveBeenCalled();
    });

    /** What A's feed still says, from the call that ended its turn on. */
    function lastWords(first: CommGraphCloudSubscriptionRequest): void {
      act(() => {
        first.handlers.onStatus("unreachable");
        first.handlers.onEvent(sent(120, "Late row"));
        first.handlers.onSnapshot([sent(121, "Later row")], 130, 110);
        first.handlers.onCaughtUp(pairCursor(130), 130);
        first.handlers.onStatus("denied");
      });
    }

    function expectNothingOfThem(): void {
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.queryByText("Late row")).toBeNull();
      expect(screen.queryByText("Later row")).toBeNull();
      expectNotice("");
    }

    it("applies nothing A's feed still says, and leaves the cursor of the feed B shares", async () => {
      twoComputers();
      pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
      setup(true, true);
      await reads(1);

      lastWords(await openedFeed(0));
      const second = await openedFeed(1);
      await publish();

      expectNothingOfThem();
      expect(second.readSinceCursor()).toEqual(pairCursor(101));
    });

    it("applies nothing A's feed still says to the feed of B, a team's", async () => {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b"];
      pairReadFixture.pages = [
        pageAt([sent(101, "Page row")], 101),
        pageAt([sent(102, "Team row")], 102),
      ];
      setup(true, true);
      await reads(1);

      lastWords(await openedFeed(0));
      await reads(2);
      const second = await openedFeed(1);
      await publish();

      expectNothingOfThem();
      expect(screen.getByText("Team row")).toBeTruthy();
      expect(second.readSinceCursor()).toEqual(pairCursor(102));
    });
  });

  describe("a refusal by a computer that is not the person's own", () => {
    /** The computers are now `hostIds`, A the person's and the rest a team's. */
    function list(
      handle: OpenEpicStoreHandle,
      view: RenderResult,
      hostIds: ReadonlyArray<string>,
    ): void {
      configureFeed(hostIds, hostIds, "host-a", false);
      feedConfiguration.teamHostIds = ["host-b", "host-c"];
      view.rerender(tile(handle));
    }

    /** The pair's first page in from A, the person's, its feed open. */
    async function readFromA(queued: ReadonlyArray<PairReadQueued>) {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b", "host-c"];
      pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101), ...queued];
      const rendered = setup(true, true);
      await reads(1);
      await openedFeed(0);
      return rendered;
    }

    it("on a page read, passes over the team's computer and goes on from the person's own place", async () => {
      const fromC = deferred<PairReadPageFixture>();
      const { handle, view } = await readFromA(["denied", fromC.promise]);

      list(handle, view, ["host-b", "host-c"]);
      await reads(3);
      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("");
      list(handle, view, ["host-a", "host-b", "host-c"]);
      await failRead(fromC);
      const back = await openedFeed(1);

      expect(back.hostId).toBe("host-a");
      expect(back.readSinceCursor()).toEqual(pairCursor(101));
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-b",
        "host-c",
      ]);
      expect(screen.getByText("Page row")).toBeTruthy();
    });

    it("on a live feed, takes the team's messages away, asks the team's other computer for its newest page, and goes on from the person's own place", async () => {
      const fromC = deferred<PairReadPageFixture>();
      const { handle, view } = await readFromA([
        pageAt([sent(102, "Team row")], 102),
        fromC.promise,
      ]);

      list(handle, view, ["host-b", "host-c"]);
      await reads(2);
      const refusing = await openedFeed(1);
      expect(refusing.hostId).toBe("host-b");
      expect(screen.getByText("Team row")).toBeTruthy();
      act(() => refusing.handlers.onStatus("denied"));
      await reads(3);
      await publish();
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.queryByText("Team row")).toBeNull();
      expect(pairReadFixture.requests[2]?.before).toBeNull();
      expectNotice("");
      list(handle, view, ["host-a", "host-b", "host-c"]);
      await failRead(fromC);
      const back = await openedFeed(2);

      expect(back.hostId).toBe("host-a");
      expect(back.readSinceCursor()).toEqual(pairCursor(101));
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-b",
        "host-c",
      ]);
    });

    it("on a page read, with no other computer left, goes to the whole feed with its rows", async () => {
      const { handle, view } = await readFromA(["denied"]);

      list(handle, view, ["host-b"]);
      await reads(2);
      const whole = await wholeFeed(1);
      await publish();

      expect(whole.hostId).toBe("host-b");
      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("Loading this task's messages…");
    });

    it("on a live feed, with no other computer left, goes to the whole feed without the team's rows", async () => {
      const { handle, view } = await readFromA([
        pageAt([sent(102, "Team row")], 102),
      ]);

      list(handle, view, ["host-b"]);
      await reads(2);
      const refusing = await openedFeed(1);
      act(() => refusing.handlers.onStatus("denied"));
      await wholeFeed(2);
      await publish();

      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.queryByText("Team row")).toBeNull();
      expectNotice("Loading this task's messages…");
    });

    it("passes over a computer whose owner is not known", async () => {
      twoComputers();
      feedConfiguration.unownedHostIds = ["host-a"];
      pairReadFixture.pages = ["denied", onlyPage("Page row")];
      setup(true, true);
      await reads(2);

      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("");
      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    });
  });

  describe("an older page on its way when its computer fails", () => {
    /** The reader is at the top of a one-row list, its older page out with A. */
    async function outWithA() {
      twoComputers();
      const older = deferred<PairReadPageFixture>();
      pairReadFixture.pages = [
        { ...pageAt([sent(101, "Page row")], 101), next: pairPosition(100) },
        older.promise,
        deferred<PairReadPageFixture>().promise,
      ];
      const handle = openTask(true);
      const view = render(tabTile(handle, true));
      await reads(1);
      await reads(2);
      return { older, handle, view };
    }

    function expectAskedOfBOnce(): void {
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-a",
        "host-b",
      ]);
      expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    }

    it("is asked of the next computer by the list, once, with no scroll", async () => {
      const { older } = await outWithA();

      await failRead(older);
      await reads(3);
      await advanceLegendListTime(60_000);

      expectAskedOfBOnce();
    });

    it("is asked of no computer while the tab is hidden, and once when it is shown", async () => {
      const { older, handle, view } = await outWithA();
      view.rerender(tabTile(handle, false));

      await failRead(older);
      await advanceLegendListTime(60_000);
      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
      view.rerender(tabTile(handle, true));
      await reads(3);
      await advanceLegendListTime(60_000);

      // B was asked nothing: a relay taken up again starts from the tab's
      // own computer.
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-a",
        "host-a",
      ]);
      expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    });

    it("is not asked again while hidden when the client goes and comes back, and once when shown", async () => {
      const { handle, view } = await outWithA();
      view.rerender(tabTile(handle, false));

      pairReadFixture.clientAvailable = false;
      view.rerender(tabTile(handle, false));
      await settleLegendList();
      pairReadFixture.clientAvailable = true;
      view.rerender(tabTile(handle, false));
      await advanceLegendListTime(60_000);
      expect(pairReadFixture.requests).toHaveLength(2);
      view.rerender(tabTile(handle, true));
      await reads(3);
      await advanceLegendListTime(60_000);

      expect(pairReadFixture.requests).toHaveLength(3);
      expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    });
  });

  describe("a handed-over row and the feeds that relayed the shared one", () => {
    /** The shared feed leaves computer A for B, which catches up to `head`. */
    async function relayedByB(
      whole: CommGraphCloudSubscriptionRequest,
      head: number,
    ): Promise<CommGraphCloudSubscriptionRequest> {
      act(() => whole.handlers.onStatus("unreachable"));
      const next = await wholeFeed(2);
      expect(next.hostId).toBe("host-b");
      await catchUp(next, head);
      return next;
    }

    it("stays when a team's computer relayed past its version and then goes", async () => {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b"];
      const { whole, handle, view } = await handedOver(30, []);
      await relayedByB(whole, 500);

      configureFeed(["host-a"], ["host-a", "host-b"], "host-a", false);
      feedConfiguration.teamHostIds = ["host-b"];
      feedConfiguration.offlineHostIds = ["host-b"];
      view.rerender(tile(handle));
      await publish();

      expect(screen.getByText("Handed row")).toBeTruthy();
    });

    it("does not come back, once gone, when a team's computer relays afterwards", async () => {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b"];
      const { whole } = await handedOver(8, []);
      await catchUp(whole, 9);
      expect(screen.queryByText("Handed row")).toBeNull();

      await relayedByB(whole, 500);

      expect(screen.queryByText("Handed row")).toBeNull();
    });

    it("stays when a computer without an owner says it was deleted, and goes once its owner is named and says so", async () => {
      feedConfiguration.unownedHostIds = ["host-a"];
      const { whole, handle, view } = await handedOver(8, []);
      act(() => whole.handlers.onSnapshot([sent(8, "Handed row")], 8, null));
      await publish();
      act(() => whole.handlers.onSnapshot([], 20, 9));
      await publish();
      expect(screen.getByText("Handed row")).toBeTruthy();

      feedConfiguration.unownedHostIds = [];
      view.rerender(tile(handle));
      const again = await wholeFeed(2);
      expect(again.readSinceCursor()).toBeNull();
      expect(screen.getByText("Handed row")).toBeTruthy();
      act(() => again.handlers.onSnapshot([], 20, 9));
      await publish();

      expect(screen.queryByText("Handed row")).toBeNull();
    });

    it("stays once a computer whose feed is not known has relayed", async () => {
      twoComputers();
      feedConfiguration.unownedHostIds = ["host-b"];
      const { whole } = await handedOver(30, []);
      await catchUp(whole, 10);

      await relayedByB(whole, 40);

      expect(screen.getByText("Handed row")).toBeTruthy();
    });
  });
});
