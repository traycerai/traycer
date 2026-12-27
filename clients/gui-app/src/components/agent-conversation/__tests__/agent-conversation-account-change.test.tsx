import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  type PairReadPageFixture,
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
} from "./agent-conversation-tab-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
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
      before.handlers.onEvent(sent(198, "First 198"));
      before.handlers.onSnapshot([], 300, 300);
    });
    await publish();

    expect(pairReadFixture.requests).toHaveLength(3);
    expect(pairReadFixture.requests[2]?.before).toBeNull();
    expect(pairReadFixture.signals[1]?.aborted).toBe(true);
    expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
    expect(screen.getByText("Second 199")).toBeTruthy();
    expect(screen.queryByText(/^First/)).toBeNull();
    const after = await openedFeed(1);
    expect(after.readSinceCursor()).toEqual(pairCursor(199));
  });
});
