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

  it("draws the fallback feed page after every pair relay has failed", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = [onlyPage("Drawn row")];
    setup(true, true);
    await reads(1);
    const first = await openedFeed(0);
    act(() => first.handlers.onStatus("unreachable"));
    const second = await openedFeed(1);
    expect(second.hostId).toBe("host-b");
    expectBubble("Drawn row");

    act(() => second.handlers.onStatus("unreachable"));
    const whole = await wholeFeed(2);
    await publish();
    expectNotice("No messages between them yet.");
    expect(screen.queryByText("Drawn row")).toBeNull();

    await deliver(whole, [liveMessage("Whole feed row")]);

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
    await deliver(await wholeFeed(1), [sent(120, "Whole row")]);
    expect(screen.queryByText("Page row")).toBeNull();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expect(screen.getByText("Whole row")).toBeTruthy();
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

    expect(openerCalls.closes[0]).toHaveBeenCalled();
    expect(openerCalls.calls).toHaveLength(1);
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

    function expectReadThroughAOnly(): void {
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(openerCalls.closes[0]).not.toHaveBeenCalled();
      expect(openerCalls.calls.map((call) => call.hostId)).toEqual(["host-a"]);
      expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    }

    /** Nobody listed can be dialled, and the task's chats name `taskHostIds`. */
    function restartAll(
      handle: OpenEpicStoreHandle,
      view: RenderResult,
      taskHostIds: ReadonlyArray<string>,
    ): void {
      feedConfiguration.hostIds = taskHostIds;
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

      restartAll(handle, view, []);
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

    it("keeps A's row and waits when A, which the task's chats name, does not answer while it restarts either, and goes on once A is back", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);
      restartAll(handle, view, ["host-a"]);

      endStreams();
      // Named by the task's chats, it is asked once more.
      const again = await openedFeed(1);
      act(() => again.handlers.onStatus("unreachable"));
      await settleLegendList();
      expectUnavailable();
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(openerCalls.calls).toHaveLength(2);

      feedConfiguration.offlineHostIds = ["host-b"];
      view.rerender(tile(handle));
      const back = await openedFeed(2);
      expect(back.hostId).toBe("host-a");
      expect(back.readSinceCursor()).toEqual(pairCursor(101));
    });

    it("lets A finish an older read while it restarts", async () => {
      const older = deferred<PairReadPageFixture>();
      const { handle, view } = await readThroughA([
        emptyPageBefore(100),
        older.promise,
      ]);

      restartAll(handle, view, []);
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

    it("ends A's turn when A belongs to a team once it restarts, and starts again in the team's feed then", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);
      pairReadFixture.pages = [pageAt([sent(80, "Team row")], 80)];

      feedConfiguration.teamHostIds = ["host-a"];
      restartAll(handle, view, []);
      await settleLegendList();
      expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
      expectUnavailable();
      expect(screen.getByText("Row from A")).toBeTruthy();

      feedConfiguration.offlineHostIds = ["host-b"];
      view.rerender(tile(handle));
      await reads(2);

      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
      expect(pairReadFixture.requests[1]?.before).toBeNull();
      expect(screen.getByText("Team row")).toBeTruthy();
      expect(screen.queryByText("Row from A")).toBeNull();
    });

    it("ends A's turn once the list of computers is withdrawn, and goes on from there once it is back", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);

      feedConfiguration.directoryHosts = null;
      view.rerender(tile(handle));
      await settleLegendList();
      expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
      expect(screen.getByText("Row from A")).toBeTruthy();

      feedConfiguration.directoryHosts = ["host-a", "host-b"];
      view.rerender(tile(handle));
      const feed = await openedFeed(1);
      expect(feed.hostId).toBe("host-a");
      expect(feed.readSinceCursor()).toEqual(pairCursor(101));
      expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    });

    it("goes on through B, from where A left off, once it is listed without A", async () => {
      const { handle, view } = await readThroughA([onlyPage("Row from A")]);
      restartAll(handle, view, []);

      configureFeed(["host-b"], ["host-b"], "host-a", false);
      view.rerender(tile(handle));
      const feed = await openedFeed(1);

      expect(feed.hostId).toBe("host-b");
      expect(feed.readSinceCursor()).toEqual(pairCursor(101));
      expect(screen.getByText("Row from A")).toBeTruthy();
      expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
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
    pairReadFixture.pages = [onlyPage("Page row")];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    await openedFeed(0);
    view.rerender(tabTile(handle, false));

    configureFeed(["host-b"], ["host-b"], "host-a", false);
    view.rerender(tabTile(handle, false));
    await settleLegendList();
    expect(openerCalls.calls).toHaveLength(1);

    view.rerender(tabTile(handle, true));
    const feed = await openedFeed(1);
    expect(feed.hostId).toBe("host-b");
    expect(feed.readSinceCursor()).toEqual(pairCursor(101));
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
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
});
