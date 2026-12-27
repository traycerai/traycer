import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  AUTH_CONTEXT,
  addThreads,
  configureFeed,
  deliver,
  expectNotice,
  expectUnavailable,
  feedConfiguration,
  holdInSharedFeed,
  moveReadiness,
  onlyPage,
  openedFeed,
  openerCalls,
  pageAt,
  pairReadFixture,
  publish,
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
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { deferred, pairPosition } from "./pair-read-fixtures";

function expectAbsent(text: string): void {
  expect(screen.queryByText(text)).toBeNull();
}

describe("a conversation the whole feed has taken over", () => {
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

  it("draws nothing of its pages once it is on the whole feed", async () => {
    await pagesThenWholeFeed();
    await publish();

    expectAbsent("Older page row");
    expectAbsent("Page row");
    expectNotice("Loading this task's messages…");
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

  it("keeps the reader's place over a sign-out", async () => {
    pairReadFixture.pages = [newest, newest];
    setup(true, true);
    await reads(1);
    await openedFeed(0);
    readUpFrom("Row 99", 900);
    await settleLegendList();
    const top = rowTop("Row 89");

    act(() => useAuthStore.getState().setSignedOut());
    await settleLegendList();
    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
    await reads(2);

    expect(rowTop("Row 89")).toBe(top);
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

  it("starts a new read from the whole feed once its feed is another", async () => {
    pairReadFixture.pages = ["fail", pageAt([sent(80, "Team row")], 80)];
    const { handle, view } = setup(true, true);
    await reads(1);
    await deliver(await wholeFeed(0), [sent(120, "Whole row")]);
    expect(screen.getByText("Whole row")).toBeTruthy();

    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));
    await reads(2);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    expect(pairReadFixture.requests[1]?.before).toBeNull();
    expect(screen.getByText("Team row")).toBeTruthy();
    expectAbsent("Whole row");
  });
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
