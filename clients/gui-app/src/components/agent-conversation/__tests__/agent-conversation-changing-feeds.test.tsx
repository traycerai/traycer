import { act, screen, type RenderResult } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  feedConfiguration,
  type PairReadPageFixture,
  type PairReadQueued,
  pairReadFixture,
  configureFeed,
  tile,
  setup,
  sent,
  pageAt,
  reads,
  openedFeed,
  wholeFeed,
  deliver,
  moveReadiness,
  onlyPage,
  expectNotice,
  expectUnavailable,
  openerCalls,
} from "./agent-conversation-tab-test-support";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { deferred, pairCursor, pairPosition } from "./pair-read-fixtures";

const BOTH = ["host-a", "host-b"];

interface Rendered {
  readonly handle: OpenEpicStoreHandle;
  readonly view: RenderResult;
}

function expectAbsent(text: string): void {
  expect(screen.queryByText(text)).toBeNull();
}

/** The computers listed are now `hostIds`, those in `teamHostIds` a team's. */
function list(
  { handle, view }: Rendered,
  hostIds: ReadonlyArray<string>,
  teamHostIds: ReadonlyArray<string>,
): void {
  configureFeed(hostIds, hostIds, "host-a", false);
  feedConfiguration.teamHostIds = teamHostIds;
  view.rerender(tile(handle));
}

describe("a tab whose list of computers has not been read", () => {
  it("asks nobody and says it is loading, and reads once the list is in", async () => {
    configureFeed(["host-a"], null, "host-a", false);
    pairReadFixture.pages = [onlyPage("Page row")];
    const { handle, view } = setup(true, true);
    await settleLegendList();
    expect(pairReadFixture.askedHosts).toEqual([]);
    expect(openerCalls.calls).toHaveLength(0);
    expectNotice("Loading this task's messages…");

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));
    await reads(1);

    expect(screen.getByText("Page row")).toBeTruthy();
    expectNotice("");
  });

  it("reads through the cloud at once when that serves the task", async () => {
    configureFeed(["host-a"], null, POOL_HOST_ID, false);
    pairReadFixture.pages = [onlyPage("Page row")];
    setup(true, true);
    await reads(1);

    expect(pairReadFixture.askedHosts).toEqual([POOL_HOST_ID]);
    expect(screen.getByText("Page row")).toBeTruthy();
  });

  it("does not ask a computer of the task that the list, once in, does not have", async () => {
    configureFeed(["host-b"], [], "host-a", false);
    setup(true, true);
    await settleLegendList();

    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual([]);
  });
});

describe("a tab whose own computer cannot be asked, with a team's in the list", () => {
  /** A is the person's and is asked first. B is a team's. */
  async function readThroughA(
    pages: ReadonlyArray<PairReadQueued>,
  ): Promise<Rendered> {
    configureFeed(BOTH, BOTH, "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    pairReadFixture.pages = [...pages];
    const rendered = setup(true, true);
    await reads(1);
    await openedFeed(0);
    return rendered;
  }

  it("asks A alone for a page that A fails once, and again once A is back", async () => {
    const { handle, view } = await readThroughA([
      { ...pageAt([sent(101, "Page row")], 101), next: pairPosition(100) },
      "fail",
      pageAt([sent(60, "Older row")], 101),
    ]);
    await reads(2);
    const whole = await wholeFeed(1);
    await deliver(whole, [sent(120, "Whole row")]);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
    expect(screen.getByText("Page row")).toBeTruthy();
    expect(screen.getByText("Whole row")).toBeTruthy();

    moveReadiness(handle, view, "host-a");
    await settleLegendList();
    await reads(3);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a", "host-a"]);
    expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    expect(screen.getByText("Older row")).toBeTruthy();
    expect(screen.getByText("Page row")).toBeTruthy();
    expectAbsent("Whole row");
  });

  it("starts again in the team's feed once A is offline, and stays there when A is back", async () => {
    const fromB = deferred<PairReadPageFixture>();
    const { handle, view } = await readThroughA([
      onlyPage("Row from A"),
      fromB.promise,
    ]);

    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));
    await reads(2);
    expect(pairReadFixture.askedHosts).toEqual(BOTH);
    expect(pairReadFixture.requests[1]?.before).toBeNull();
    expect(screen.getByText("Row from A")).toBeTruthy();
    expectNotice("");
    await act(async () => {
      fromB.resolve(pageAt([sent(80, "Row from B")], 80));
      await fromB.promise;
    });
    const feed = await openedFeed(1);
    expect(feed.hostId).toBe("host-b");
    expect(feed.readSinceCursor()).toEqual(pairCursor(80));

    feedConfiguration.offlineHostIds = [];
    view.rerender(tile(handle));
    await settleLegendList();

    expect(openerCalls.closes[1]).not.toHaveBeenCalled();
    expect(pairReadFixture.askedHosts).toEqual(BOTH);
    expect(screen.getByText("Row from B")).toBeTruthy();
    expectAbsent("Row from A");
  });
});

describe("a task that moves while the tab is open", () => {
  it.each([
    { from: "a team", to: "the person", before: ["host-a"], after: [] },
    { from: "the person", to: "a team", before: [], after: ["host-b"] },
  ])(
    "from $from to $to: starts again from the newest page there, over the list there was",
    async ({ before, after }) => {
      const older = deferred<PairReadPageFixture>();
      const newest = deferred<PairReadPageFixture>();
      configureFeed(["host-a"], ["host-a"], "host-a", false);
      feedConfiguration.teamHostIds = before;
      pairReadFixture.pages = [
        { ...onlyPage("Row from before"), next: pairPosition(100) },
        older.promise,
        newest.promise,
      ];
      const rendered = setup(true, true);
      await reads(1);
      await reads(2);
      await openedFeed(0);

      list(rendered, ["host-b"], after);
      await reads(3);

      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-a",
        "host-b",
      ]);
      expect(pairReadFixture.requests[2]?.before).toBeNull();
      expect(pairReadFixture.signals[1]?.aborted).toBe(true);
      expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
      expect(screen.getByText("Row from before")).toBeTruthy();
      expect(screen.queryByTestId("agent-conversation-older")).toBeNull();
      expectNotice("");

      await act(async () => {
        older.resolve(pageAt([sent(70, "Late row")], 101));
        newest.resolve(pageAt([sent(80, "Row from after")], 80));
        await newest.promise;
      });
      const feed = await openedFeed(1);

      expect(feed.hostId).toBe("host-b");
      expect(feed.readSinceCursor()).toEqual(pairCursor(80));
      expect(screen.getByText("Row from after")).toBeTruthy();
      expectAbsent("Row from before");
      expectAbsent("Late row");
    },
  );
});

describe("a team's computer that refuses", () => {
  it("is not asked again, nor another of that team, and the person's own is once it is listed", async () => {
    configureFeed(["host-b", "host-c"], ["host-b", "host-c"], "host-a", false);
    feedConfiguration.teamHostIds = ["host-b", "host-c"];
    pairReadFixture.pages = ["denied", onlyPage("Row from A")];
    const rendered = setup(true, true);
    await reads(1);
    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual(["host-b"]);

    list(rendered, ["host-a", "host-b", "host-c"], ["host-b", "host-c"]);
    await reads(2);

    expect(pairReadFixture.askedHosts).toEqual(["host-b", "host-a"]);
    expect(screen.getByText("Row from A")).toBeTruthy();
    expect(openerCalls.calls.map((call) => call.hostId)).toEqual(["host-a"]);
  });

  it("on a live feed, takes the team's messages away at once, and reads the person's own next", async () => {
    configureFeed(BOTH, BOTH, "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    feedConfiguration.offlineHostIds = ["host-a"];
    const own = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [onlyPage("Team row"), own.promise];
    const { handle, view } = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expect(feed.hostId).toBe("host-b");
    feedConfiguration.offlineHostIds = [];
    view.rerender(tile(handle));

    act(() => feed.handlers.onStatus("denied"));
    await reads(2);

    expect(pairReadFixture.askedHosts).toEqual(["host-b", "host-a"]);
    expect(pairReadFixture.requests[1]?.before).toBeNull();
    expectAbsent("Team row");
    expectNotice("Loading this task's messages…");
  });

  it("leaves the person's messages on screen when it was asked in their computer's place", async () => {
    pairReadFixture.pages = [onlyPage("Page row"), "denied"];
    const rendered = setup(true, true);
    await reads(1);
    await openedFeed(0);

    list(rendered, ["host-b"], ["host-b"]);
    await reads(2);

    expect(screen.getByText("Page row")).toBeTruthy();
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("is not asked again while it restarts with nobody known to be there", async () => {
    configureFeed(["host-b"], ["host-b"], "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    pairReadFixture.pages = [onlyPage("Team row"), onlyPage("Team row")];
    const { handle, view } = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    feedConfiguration.offlineHostIds = ["host-b"];
    view.rerender(tile(handle));
    await settleLegendList();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expectUnavailable();
    expectAbsent("Team row");
    expect(pairReadFixture.askedHosts).toEqual(["host-b"]);
  });

  it("is asked for the newest messages once it is the person's", async () => {
    feedConfiguration.teamHostIds = ["host-a"];
    pairReadFixture.pages = ["denied", onlyPage("Page row")];
    const { handle, view } = setup(true, true);
    await reads(1);
    expectUnavailable();

    feedConfiguration.teamHostIds = [];
    view.rerender(tile(handle));
    await reads(2);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
    expect(screen.getByText("Page row")).toBeTruthy();
  });
});

describe("a computer without an owner that a team takes over", () => {
  /** A brought a message while it had no owner. */
  async function readUnowned(
    pages: ReadonlyArray<PairReadQueued>,
  ): Promise<Rendered> {
    feedConfiguration.unownedHostIds = ["host-a"];
    pairReadFixture.pages = [onlyPage("Row from before"), ...pages];
    const rendered = setup(true, true);
    await reads(1);
    await openedFeed(0);
    return rendered;
  }

  it("is read as the team's from then on, from the newest page", async () => {
    const rendered = await readUnowned([pageAt([sent(80, "Team row")], 80)]);

    list(rendered, ["host-a"], ["host-a"]);
    await reads(2);

    expect(pairReadFixture.requests[1]?.before).toBeNull();
    expect(screen.getByText("Team row")).toBeTruthy();
    expectAbsent("Row from before");
  });

  it("leaves nothing it had brought on screen once the person is refused", async () => {
    const rendered = await readUnowned([]);
    list(rendered, ["host-b"], ["host-a"]);
    const feed = await openedFeed(1);
    expect(screen.getByText("Row from before")).toBeTruthy();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expectUnavailable();
    expectAbsent("Row from before");
  });
});
