import { act, screen, type RenderResult } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  AUTH_CONTEXT,
  chatMessagesFixture,
  feedConfiguration,
  type PairReadPageFixture,
  type PairReadQueued,
  pairReadFixture,
  configureFeed,
  tile,
  setup,
  addThreads,
  sent,
  pageAt,
  holdInSharedFeed,
  claimSharedFeed,
  reads,
  openedFeed,
  wholeFeed,
  publish,
  catchUpWith,
  moveReadiness,
  onlyPage,
  expectUnavailable,
} from "./agent-conversation-tab-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { pairCursor } from "./pair-read-fixtures";

const BOTH = ["host-a", "host-b"];

function expectAbsent(text: string): void {
  expect(screen.queryByText(text)).toBeNull();
}

/** A frame of `feed` saying the cloud has deleted every message below `below`. */
async function deleteBelow(
  feed: CommGraphCloudSubscriptionRequest,
  below: number,
): Promise<void> {
  act(() => feed.handlers.onSnapshot([], below, below));
  await publish();
}

async function loseSession(): Promise<void> {
  act(() =>
    useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
  );
  await settleLegendList();
}

describe("a message read before its computer's owner was known", () => {
  /** B's page and feed, in a tab that only has the task's chats to go by. */
  async function readFromB(secondPage: PairReadPageFixture) {
    configureFeed(["host-b"], undefined, "host-a", false);
    pairReadFixture.pages = [onlyPage("Row from B"), secondPage];
    const rendered = setup(true, true);
    await reads(1);
    await openedFeed(0);
    expect(screen.getByText("Row from B")).toBeTruthy();
    return rendered;
  }

  function listDirectory(
    handle: OpenEpicStoreHandle,
    view: RenderResult,
    listed: ReadonlyArray<string>,
  ): void {
    configureFeed(["host-b"], listed, "host-a", false);
    view.rerender(tile(handle));
  }

  it("goes away when another of the person's computers says it was deleted", async () => {
    const { handle, view } = await readFromB(pageAt([], 101));

    listDirectory(handle, view, BOTH);
    await settleLegendList();
    await deleteBelow(await openedFeed(1), 102);

    expectAbsent("Row from B");
  });

  it("stays through a deletion while its computer has no owner, and goes once the owner is named", async () => {
    // A's page stops before the message arrived, so it says nothing of it.
    const { handle, view } = await readFromB(pageAt([], 100));
    configureFeed(["host-b"], BOTH, "host-a", false);
    feedConfiguration.unownedHostIds = ["host-b"];
    view.rerender(tile(handle));
    await reads(2);
    await deleteBelow(await openedFeed(1), 102);
    expect(screen.getByText("Row from B")).toBeTruthy();

    listDirectory(handle, view, BOTH);
    await settleLegendList();

    expectAbsent("Row from B");
  });

  it("goes away when the computers turn out not to include the one it came from", async () => {
    const { handle, view } = await readFromB(pageAt([], 100));

    listDirectory(handle, view, ["host-a"]);
    await reads(2);
    await settleLegendList();

    expectAbsent("Row from B");
  });

  it("is not asked for through a computer that the list, once known, does not have", async () => {
    configureFeed(["host-b"], [], "host-a", false);
    setup(true, true);
    await settleLegendList();

    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual([]);
  });
});

describe("a removed message, however the tab reads next", () => {
  /** The tab's only computer fails, and the whole feed is shown. */
  async function fallBackToWholeFeed() {
    pairReadFixture.pages = [
      pageAt([sent(90, "Kept row"), sent(100, "Removed row")], 100),
    ];
    const rendered = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expect(screen.getByText("Removed row")).toBeTruthy();
    act(() => feed.handlers.onStatus("unreachable"));
    return { ...rendered, whole: await wholeFeed(1) };
  }

  /** The computer comes back; its feed, the pair's own, has sent nothing yet. */
  async function backOnPages(
    handle: OpenEpicStoreHandle,
    view: RenderResult,
  ): Promise<void> {
    moveReadiness(handle, view, "host-a");
    const back = await openedFeed(3);
    await settleLegendList();
    expect(back.readSinceCursor()).toEqual(pairCursor(100));
    expectAbsent("Whole row");
  }

  it("stays away after the whole feed came past it without it", async () => {
    const { handle, view, whole } = await fallBackToWholeFeed();
    await catchUpWith(
      whole,
      [sent(90, "Kept row"), sent(120, "Whole row")],
      120,
    );
    expect(screen.getByText("Whole row")).toBeTruthy();
    expectAbsent("Removed row");

    await backOnPages(handle, view);

    expectAbsent("Removed row");
    expect(screen.getByText("Kept row")).toBeTruthy();
  });

  it("stays away after the whole feed said everything that old was deleted", async () => {
    const { handle, view, whole } = await fallBackToWholeFeed();
    act(() => {
      whole.handlers.onSnapshot([sent(120, "Whole row")], 120, 101);
      whole.handlers.onCaughtUp(null, 120);
    });
    await publish();
    expect(screen.getByText("Whole row")).toBeTruthy();

    await backOnPages(handle, view);

    expectAbsent("Kept row");
    expectAbsent("Removed row");
  });

  it("is not in the whole feed's list as that is made, once the shared feed has come past it without it", async () => {
    await holdInSharedFeed([sent(90, "Kept row"), sent(120, "Whole row")]);

    await fallBackToWholeFeed();

    expect(screen.getByText("Whole row")).toBeTruthy();
    expect(chatMessagesFixture.rowsAsMade).toBe(2);
  });

  it("is not drawn from the shared feed, while nobody can be asked, once the pair's feed deleted it", async () => {
    await holdInSharedFeed([sent(100, "Removed row")]);
    // The page was read before the message arrived, so only the feed tells.
    pairReadFixture.pages = [pageAt([sent(99, "Page row")], 99)];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    act(() => feed.handlers.onSnapshot([sent(110, "Live row")], 110, 101));
    await publish();

    await loseSession();

    expect(screen.getByText("Live row")).toBeTruthy();
    expectAbsent("Removed row");
  });

  it("is not drawn from the shared feed, while nobody can be asked, once a page covering its time left it out", async () => {
    await holdInSharedFeed([sent(99, "Page row"), sent(100, "Removed row")]);
    pairReadFixture.pages = [pageAt([sent(99, "Page row")], 101)];
    const { handle } = setup(true, true);
    await reads(1);

    await loseSession();

    expect(screen.getByText("Page row")).toBeTruthy();
    expectAbsent("Removed row");

    // The page is let go of, as it was read without the thread.
    act(() => addThreads(handle, 1));
    await settleLegendList();

    expect(screen.getByText("Page row")).toBeTruthy();
    expectAbsent("Removed row");
  });
});

describe("a computer that changes owners", () => {
  it("keeps the person's messages when the shared feed it relayed for a team is the person's now", async () => {
    function listComputers(teamHostIds: ReadonlyArray<string>): void {
      configureFeed(["host-b"], BOTH, "host-a", false);
      feedConfiguration.teamHostIds = teamHostIds;
      feedConfiguration.offlineHostIds = ["host-a"];
    }
    listComputers(["host-a"]);
    pairReadFixture.pages = [pageAt([sent(100, "Personal row")], 100)];
    const { handle, view } = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    await holdInSharedFeed([sent(800, "Team row")]);

    listComputers([]);
    view.rerender(tile(handle));
    act(() => feed.handlers.onStatus("unreachable"));
    await wholeFeed(1);
    await publish();

    expect(screen.getByText("Team row")).toBeTruthy();
    expect(screen.getByText("Personal row")).toBeTruthy();
  });

  it("is asked again for the newest messages once it is the person's, after refusing as a team's", async () => {
    feedConfiguration.teamHostIds = ["host-a"];
    pairReadFixture.pages = ["denied", onlyPage("Page row")];
    const { handle, view } = setup(true, true);
    await reads(1);
    await openedFeed(0);

    feedConfiguration.teamHostIds = [];
    view.rerender(tile(handle));
    await settleLegendList();

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
    expect(screen.getByText("Page row")).toBeTruthy();
  });

  it("is asked once more when its owner is named the person's, and its refusal then is final", async () => {
    feedConfiguration.unownedHostIds = ["host-a"];
    pairReadFixture.pages = [
      onlyPage("Page row"),
      "denied",
      onlyPage("Row from B"),
    ];
    const { handle, view } = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    act(() => feed.handlers.onStatus("denied"));
    await openedFeed(1);

    configureFeed(BOTH, BOTH, "host-a", false);
    view.rerender(tile(handle));
    await settleLegendList();

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
    expectUnavailable();
  });
});

describe("a computer without an owner that a team takes over", () => {
  /** A brought a message while it had no owner. It is the team's from then on. */
  async function takenOver(pages: ReadonlyArray<PairReadQueued>) {
    feedConfiguration.unownedHostIds = ["host-a"];
    pairReadFixture.pages = [onlyPage("Row from before"), ...pages];
    const rendered = setup(true, true);
    await reads(1);
    await openedFeed(0);
    expect(screen.getByText("Row from before")).toBeTruthy();
    feedConfiguration.unownedHostIds = [];
    feedConfiguration.teamHostIds = ["host-a"];
    return rendered;
  }

  it("does not pass off as the team's what it had brought, and brings the team's own", async () => {
    const { handle, view } = await takenOver([
      pageAt([sent(80, "Team row")], 80),
    ]);

    view.rerender(tile(handle));
    await settleLegendList();

    expectAbsent("Row from before");
    expect(screen.getByText("Team row")).toBeTruthy();
  });

  it("leaves nothing it had brought on screen once the person is refused", async () => {
    const { handle, view } = await takenOver(["denied"]);

    configureFeed(BOTH, BOTH, "host-a", false);
    feedConfiguration.teamHostIds = ["host-a"];
    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));
    await settleLegendList();

    expectUnavailable();
    expectAbsent("Row from before");
  });

  it("keeps the team's messages when the whole feed was read through it before that", async () => {
    await holdInSharedFeed([sent(800, "Row from before")]);
    feedConfiguration.teamHostIds = ["host-a"];
    pairReadFixture.pages = [pageAt([sent(100, "Team row")], 100)];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);

    act(() => feed.handlers.onStatus("unreachable"));
    await wholeFeed(1);
    await publish();

    expect(screen.getByText("Row from before")).toBeTruthy();
    expect(screen.getByText("Team row")).toBeTruthy();
  });
});

describe("a whole feed that a person's and then a team's computer relays", () => {
  it("keeps the person's messages when the team's says what was deleted there", async () => {
    configureFeed(BOTH, BOTH, "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    pairReadFixture.pages = [
      pageAt([sent(90, "Page row"), sent(100, "Personal row")], 100),
      "fail",
    ];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    act(() => feed.handlers.onStatus("unreachable"));
    await reads(2);
    const own = await wholeFeed(1);
    expect(own.hostId).toBe("host-a");
    await catchUpWith(
      own,
      [sent(90, "Page row"), sent(100, "Personal row")],
      120,
    );

    act(() => own.handlers.onStatus("unreachable"));
    const team = await openedFeed(2);
    expect(team.hostId).toBe("host-b");
    await deleteBelow(team, 105);

    expect(screen.getByText("Page row")).toBeTruthy();
    expect(screen.getByText("Personal row")).toBeTruthy();
  });
});

describe("a team's messages when a computer refuses", () => {
  /** A, the team's, has shown its message, then B, the person's, refuses. */
  async function refusedToThePerson() {
    configureFeed(BOTH, BOTH, "host-a", false);
    feedConfiguration.teamHostIds = ["host-a"];
    pairReadFixture.pages = [
      onlyPage("Team row"),
      pageAt([sent(100, "Personal row")], 100),
    ];
    const rendered = setup(true, true);
    await reads(1);
    const teamFeed = await openedFeed(0);
    act(() => teamFeed.handlers.onStatus("unreachable"));
    await reads(2);
    const ownFeed = await openedFeed(1);
    expect(screen.getByText("Personal row")).toBeTruthy();
    act(() => ownFeed.handlers.onStatus("denied"));
    await settleLegendList();
    return rendered;
  }

  it("stay after a refusal to the person, until no computer of the team is listed", async () => {
    const { handle, view } = await refusedToThePerson();

    expect(screen.getByText("Team row")).toBeTruthy();
    expectAbsent("Personal row");
    expectUnavailable();

    configureFeed(["host-b"], ["host-b"], "host-a", false);
    view.rerender(tile(handle));
    await settleLegendList();

    expectAbsent("Team row");
  });

  it("go from a refused tab when the shared feed learns they were deleted", async () => {
    await refusedToThePerson();
    const shared = await claimSharedFeed([sent(101, "Team row")]);
    expect(screen.getByText("Team row")).toBeTruthy();

    await deleteBelow(shared.request, 102);

    expectAbsent("Team row");
  });

  it("go when the team's computer is refused, those the shared feed holds too", async () => {
    feedConfiguration.teamHostIds = ["host-a"];
    pairReadFixture.pages = [onlyPage("Team row")];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    await holdInSharedFeed([sent(101, "Team row")]);

    act(() => feed.handlers.onStatus("denied"));
    await wholeFeed(1);
    await publish();

    expectAbsent("Team row");
  });
});
