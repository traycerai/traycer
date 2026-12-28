import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  addThreads,
  chatMessagesFixture,
  configureFeed,
  deliver,
  expectNotice,
  expectUnavailable,
  feedConfiguration,
  feedPageAt,
  feedReadFixture,
  holdInSharedFeed,
  moveReadiness,
  onlyPage,
  openedFeed,
  openerCalls,
  pageAt,
  pairReadFixture,
  REFUSED_PAIRS,
  publish,
  reachFirstMessage,
  readUpFrom,
  reads,
  rowTop,
  sent,
  setup,
  tile,
  wholeFeed,
  type PairReadPageFixture,
  type PairReadQueued,
} from "./agent-conversation-tab-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostCommunicationGraphFeedPageResponseV10 } from "@traycer/protocol/host/epic/communication-graph";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { deferred, pairCursor, pairPosition } from "./pair-read-fixtures";

function expectAbsent(text: string): void {
  expect(screen.queryByText(text)).toBeNull();
}

describe("a conversation the whole feed has taken over", () => {
  it("reads the filtered newest page and opens a live tail from that page", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    const shown = sent(100, "From the person’s feed page");
    const unrelated = {
      ...sent(101, "Another conversation"),
      receiverAgentId: "different",
    };
    feedReadFixture.pages = [feedPageAt([shown, unrelated], 101, null)];
    setup(true, true);
    await reads(1);
    await settleLegendList();

    expect(
      feedReadFixture.requests.map(({ direction, cursor }) => [
        direction,
        cursor,
      ]),
    ).toEqual([["before", null]]);
    expect(feedReadFixture.detailsRequests).toEqual([[shown.eventId]]);
    expect(openerCalls.calls).toHaveLength(1);
    const [tail] = openerCalls.calls;
    expect(tail.readSinceCursor()).toEqual(pairCursor(101));
    expect(screen.getByText("From the person’s feed page")).toBeTruthy();
    expectAbsent("Another conversation");
  });

  it("reads back from the feed’s page cursor when the tab reaches its first row", async () => {
    chatMessagesFixture.captureCallbacks = true;
    pairReadFixture.pages = [REFUSED_PAIRS];
    const before = pairPosition(100);
    feedReadFixture.pages = [
      feedPageAt([sent(100, "Newest row")], 100, before),
      feedPageAt([sent(50, "Older row")], 100, null),
    ];
    setup(true, true);
    await reads(1);
    await settleLegendList();
    expect(feedReadFixture.requests.map(({ cursor }) => cursor)).toEqual([
      null,
    ]);
    expect(chatMessagesFixture.drawnRows).toBe(1);

    reachFirstMessage();
    await settleLegendList();

    expect(feedReadFixture.requests.map(({ cursor }) => cursor)).toEqual([
      null,
      before,
    ]);
    expect(chatMessagesFixture.drawnRows).toBe(2);
    expect(openerCalls.calls).toHaveLength(1);
    expect(openerCalls.calls[0].readSinceCursor()).toEqual(pairCursor(100));
  });

  const pageRows = [sent(60, "Older page row"), sent(101, "Page row")];

  /** A page shown, then its only computer's feed ends. */
  async function pagesThenWholeFeed() {
    pairReadFixture.pages = [pageAt(pageRows, 101)];
    setup(true, true);
    await reads(1);
    expect(screen.getByText("Older page row")).toBeTruthy();
    expect(screen.getByText("Page row")).toBeTruthy();
    const own = await openedFeed(0);
    act(() => own.handlers.onStatus("unreachable"));
    return wholeFeed(1);
  }

  it("replaces the pair rows once an empty feed page is in", async () => {
    await pagesThenWholeFeed();
    await publish();

    expectAbsent("Older page row");
    expectAbsent("Page row");
    expectNotice("No messages between them yet.");
  });

  it("draws no message that the whole feed has deleted", async () => {
    const whole = await pagesThenWholeFeed();
    await deliver(whole, [...pageRows, sent(120, "Whole row")]);
    expect(screen.getByText("Page row")).toBeTruthy();

    act(() => whole.handlers.onSnapshot([], 120, 110));
    await publish();

    expectAbsent("Older page row");
    expectAbsent("Page row");
    expect(screen.getByText("Whole row")).toBeTruthy();
  });
});

describe("a reading place when the account changes", () => {
  /** The newest forty messages, `Row 60` to `Row 99`, with older ones left. */
  const newest: PairReadPageFixture = {
    ...pageAt(
      Array.from({ length: 40 }, (_, index) =>
        sent(60 + index, `Row ${String(60 + index)}`),
      ),
      99,
    ),
    next: pairPosition(60),
  };

  it("saves no place for the account that signed in when a refusal comes before the tab is drawn again", async () => {
    pairReadFixture.pages = [newest, newest];
    setup(true, true);
    await reads(1);
    const own = await openedFeed(0);
    const end = rowTop("Row 99");
    readUpFrom("Row 99", 900);
    await settleLegendList();
    expectAbsent("Row 99");

    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { ...PROFILE, userId: "other" },
          { userId: "other", username: "Other" },
          [],
        );
      // Acted on at once, over the first account's list.
      own.handlers.onStatus("denied");
    });
    await reads(2);
    await settleLegendList();

    expect(pairReadFixture.requests[1]?.before).toBeNull();
    expect(rowTop("Row 99")).toBe(end);
  });
});

describe("a tab on the whole feed", () => {
  interface Failure {
    readonly failed: string;
    readonly pages: ReadonlyArray<PairReadQueued>;
    readonly fail: () => Promise<void>;
  }

  const failures: ReadonlyArray<Failure> = [
    {
      failed: "feed",
      pages: [pageAt([sent(101, "Page row")], 101)],
      fail: async () => {
        await reads(1);
        const own = await openedFeed(0);
        act(() => own.handlers.onStatus("unreachable"));
      },
    },
    {
      failed: "page read",
      pages: [
        { ...pageAt([sent(101, "Page row")], 101), next: pairPosition(100) },
        "fail",
      ],
      fail: async () => {
        // The list asks for the older page once it has settled.
        await reads(1);
        await reads(2);
      },
    },
  ];

  it.each(failures)(
    "stays on the whole feed once the computer whose $failed failed is back, and reads no page",
    async ({ pages, fail }) => {
      pairReadFixture.pages = [...pages];
      const { handle, view } = setup(true, true);
      await fail();
      await deliver(await wholeFeed(1), [
        sent(101, "Page row"),
        sent(120, "Whole row"),
      ]);
      const asked = pairReadFixture.requests.length;

      moveReadiness(handle, view, "host-a");
      await settleLegendList();
      await advanceLegendListTime(60_000);

      expect(pairReadFixture.requests).toHaveLength(asked);
      // The pair's own stream goes on from its page; the whole feed is past it.
      expect(
        openerCalls.calls.filter(
          (call) => call.readSinceCursor()?.ingestVersion === 101,
        ),
      ).toHaveLength(1);
      expect(screen.getByText("Whole row")).toBeTruthy();
    },
  );
});

describe("a new read after a computer has failed", () => {
  it("asks a computer that failed again once the chats change", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = [
      "fail",
      onlyPage("Page row"),
      deferred<PairReadPageFixture>().promise,
    ];
    const { handle } = setup(true, true);
    await reads(2);
    await openedFeed(0);

    act(() => addThreads(handle, 1));
    await reads(3);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b", "host-a"]);
  });

  it("opens the listed team's feed in a build without a pool", async () => {
    expect(readProcessHostRpcTierPlan().pool).toBeNull();
    feedConfiguration.teamHostIds = ["host-a"];
    pairReadFixture.pages = [REFUSED_PAIRS];
    feedReadFixture.pages = [feedPageAt([sent(80, "Team row")], 80, null)];
    setup(true, true);
    await reads(1);
    const tail = await wholeFeed(0);

    expect(
      feedReadFixture.requests.map(({ hostId, cursor }) => [hostId, cursor]),
    ).toEqual([["host-a", null]]);
    expect(tail.hostId).toBe("host-a");
    expect(tail.readSinceCursor()).toEqual(pairCursor(80));
    expect(screen.getByText("Team row")).toBeTruthy();
  });

  it("starts another read when only a different feed is reachable without a pool", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    const replacement = deferred<HostCommunicationGraphFeedPageResponseV10>();
    feedReadFixture.pages = [
      feedPageAt([sent(120, "Person row")], 120, null),
      replacement.promise,
    ];
    const { handle, view } = setup(true, true);
    await reads(1);
    await wholeFeed(0);
    expect(screen.getByText("Person row")).toBeTruthy();

    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));
    await settleLegendList();

    expect(
      feedReadFixture.requests.map(({ hostId, cursor }) => [hostId, cursor]),
    ).toEqual([
      ["host-a", null],
      ["host-b", null],
    ]);
    expect(screen.getByText("Person row")).toBeTruthy();
    expect(openerCalls.calls).toHaveLength(1);
    await act(() => {
      replacement.resolve(feedPageAt([sent(80, "Team row")], 80, null));
      return replacement.promise;
    });
    const tail = await wholeFeed(1);
    expect(tail.readSinceCursor()).toEqual(pairCursor(80));
    expectAbsent("Person row");
    expect(screen.getByText("Team row")).toBeTruthy();
  });

  it.each([false, true])(
    "discards a supplier's pages after it changes owner (already handed over: %s)",
    async (handedOver) => {
      configureFeed(
        ["host-a", "host-b"],
        ["host-a", "host-b"],
        "host-a",
        false,
      );
      pairReadFixture.pages = [REFUSED_PAIRS];
      const replacement = deferred<HostCommunicationGraphFeedPageResponseV10>();
      feedReadFixture.pages = [
        feedPageAt([sent(120, "Misclassified row")], 120, null),
        replacement.promise,
      ];
      const { handle, view } = setup(true, true);
      await reads(1);
      const first = await wholeFeed(0);
      expect(first.hostId).toBe("host-a");
      expect(first.readSinceCursor()).toEqual(pairCursor(120));
      expect(screen.getByText("Misclassified row")).toBeTruthy();

      if (handedOver) {
        act(() => first.handlers.onStatus("unreachable"));
        const successor = await wholeFeed(1);
        expect(successor.hostId).toBe("host-b");
        expect(successor.readSinceCursor()).toEqual(pairCursor(120));
      }

      feedConfiguration.teamHostIds = ["host-a"];
      view.rerender(tile(handle));
      await settleLegendList();

      expectAbsent("Misclassified row");
      expect(openerCalls.closes.at(-1)).toHaveBeenCalledOnce();
      expect(openerCalls.calls).toHaveLength(handedOver ? 2 : 1);
      expect(
        feedReadFixture.requests.map(({ hostId, cursor }) => [hostId, cursor]),
      ).toEqual([
        ["host-a", null],
        ["host-b", null],
      ]);

      await act(() => {
        replacement.resolve(
          feedPageAt([sent(20, "Person's own row")], 20, null),
        );
        return replacement.promise;
      });
      const refreshed = await wholeFeed(handedOver ? 2 : 1);
      expect(refreshed.readSinceCursor()).toEqual(pairCursor(20));
      expect(screen.getByText("Person's own row")).toBeTruthy();
    },
  );
});

describe("a team's refusal with nobody else to ask", () => {
  it.each([
    {
      refusal: "the first page is denied",
      pages: ["denied" as const],
      refuse: () => reads(1),
    },
    {
      refusal: "the live feed is denied after a page was drawn",
      pages: [onlyPage("Page row")],
      refuse: async () => {
        await reads(1);
        const feed = await openedFeed(0);
        expect(screen.getByText("Page row")).toBeTruthy();
        act(() => feed.handlers.onStatus("denied"));
        await settleLegendList();
      },
    },
  ])(
    "draws none of the shared feed's messages when $refusal",
    async ({ pages, refuse }) => {
      feedConfiguration.teamHostIds = ["host-a"];
      await holdInSharedFeed([sent(50, "Shared row")]);
      pairReadFixture.pages = [...pages];
      setup(true, true);

      await refuse();

      expectAbsent("Shared row");
      expectAbsent("Page row");
      expectUnavailable();
    },
  );
});
