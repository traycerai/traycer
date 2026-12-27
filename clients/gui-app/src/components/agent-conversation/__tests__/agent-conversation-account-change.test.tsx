import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  type PairReadPageFixture,
  REFUSED_PAIRS,
  claimSharedFeed,
  configureFeed,
  deliver,
  failRead,
  feedConfiguration,
  holdInSharedFeed,
  moveReadiness,
  openedFeed,
  openerCalls,
  openTask,
  pageAt,
  pairReadFixture,
  publish,
  readUpFrom,
  reads,
  sent,
  tile,
  wholeFeed,
} from "./agent-conversation-tab-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { useAuthStore } from "@/stores/auth/auth-store";
import { deferred, pairCursor, pairPosition } from "./pair-read-fixtures";

/** Another person signs in while the first one's tab is open. */
async function signInAnother(): Promise<void> {
  act(() =>
    useAuthStore
      .getState()
      .setSignedIn(
        { ...PROFILE, userId: "other" },
        { userId: "other", username: "Other" },
        [],
      ),
  );
  await settleLegendList();
}

/** What the first account's stream still says once another is signed in. */
async function sayLate(
  stream: CommGraphCloudSubscriptionRequest,
): Promise<void> {
  act(() => {
    stream.handlers.onEvent(sent(198, "First 198"));
    stream.handlers.onSnapshot([], 300, 300);
  });
  await publish();
}

/** The newest page of forty messages, with older ones left to read. */
function newestPage(from: number, whose: string): PairReadPageFixture {
  const events = Array.from({ length: 40 }, (_, index) =>
    sent(from + index, `${whose} ${String(from + index)}`),
  );
  return { ...pageAt(events, from + 39), next: pairPosition(from) };
}

describe("a tab that stays open while the account changes", () => {
  it("over its own pages, reads the new account's newest page alone, with nothing of the one before", async () => {
    const older = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      newestPage(60, "First"),
      older.promise,
      newestPage(160, "Second"),
    ];
    render(tile(openTask(true)));
    await reads(1);
    const before = await openedFeed(0);
    readUpFrom("First 99", 3500);
    await settleLegendList();
    await reads(2);

    await signInAnother();
    await reads(3);
    await act(async () => {
      older.resolve(pageAt([sent(50, "First 50")], 99));
      await older.promise;
    });
    await sayLate(before);

    expect(pairReadFixture.requests).toHaveLength(3);
    expect(pairReadFixture.requests[2]?.before).toBeNull();
    expect(pairReadFixture.signals[1]?.aborted).toBe(true);
    expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
    expect(screen.getByText("Second 199")).toBeTruthy();
    expect(screen.queryByText(/^First/)).toBeNull();
    const after = await openedFeed(1);
    expect(after.readSinceCursor()).toEqual(pairCursor(199));
  });

  it("over the whole feed, reads the new account's from its start, with nothing of the one before", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS, REFUSED_PAIRS];
    render(tile(openTask(true)));
    await reads(1);
    const before = await wholeFeed(0);
    await deliver(before, [sent(120, "First 120")]);
    expect(screen.getByText("First 120")).toBeTruthy();

    await signInAnother();
    await reads(2);
    const after = await wholeFeed(1);
    expect(after.readSinceCursor()).toBeNull();
    await deliver(after, [sent(5, "Second 5")]);
    await sayLate(before);

    expect(screen.getByText("Second 5")).toBeTruthy();
    expect(screen.queryByText(/^First/)).toBeNull();
  });

  it("while it waits with nobody to ask, draws what a graph reads for the new account alone", async () => {
    const graph = await claimSharedFeed([sent(120, "First 120")]);
    configureFeed([], ["host-a"], "host-a", false);
    feedConfiguration.offlineHostIds = ["host-a"];
    render(tile(openTask(true)));
    await settleLegendList();
    expect(screen.getByText("First 120")).toBeTruthy();

    await signInAnother();
    expect(screen.queryByText("First 120")).toBeNull();
    await holdInSharedFeed([sent(5, "Second 5")]);
    await sayLate(graph.request);

    expect(screen.getByText("Second 5")).toBeTruthy();
    expect(screen.queryByText(/^First/)).toBeNull();
  });

  it("keeps the new account's message, numbered below what a graph had read for the one before, while its page read fails and once it recovers", async () => {
    const graph = await claimSharedFeed([sent(120, "First 120")]);
    const older = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      newestPage(81, "First"),
      { ...pageAt([sent(5, "Second 5")], 5), next: pairPosition(5) },
      older.promise,
    ];
    const handle = openTask(true);
    const view = render(tile(handle));
    await reads(1);
    await openedFeed(0);

    await signInAnother();
    await reads(3);
    await openedFeed(1);
    await failRead(older);
    await wholeFeed(2);
    await sayLate(graph.request);
    expect(screen.getByText("Second 5")).toBeTruthy();

    pairReadFixture.pages = [pageAt([sent(3, "Second 3")], 5)];
    moveReadiness(handle, view, "host-a");
    await settleLegendList();
    await reads(4);

    expect(screen.getByText("Second 3")).toBeTruthy();
    expect(screen.getByText("Second 5")).toBeTruthy();
    expect(screen.queryByText(/^First/)).toBeNull();
  });
});
