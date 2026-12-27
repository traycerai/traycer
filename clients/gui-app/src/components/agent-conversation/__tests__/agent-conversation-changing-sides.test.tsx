import { act, render, screen, type RenderResult } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  AUTH_CONTEXT,
  openerCalls,
  type PairReadPageFixture,
  type PairReadAnswerFixture,
  pairReadFixture,
  configureFeed,
  tabTile,
  tile,
  openTask,
  addThreads,
  setup,
  sent,
  pageAt,
  reads,
  openedFeed,
  wholeFeed,
  publish,
  catchUpWith,
  endStreams,
  expectNotice,
  onlyPage,
  liveMessage,
  REFUSED_PAIRS,
  UNAVAILABLE_NOTICE,
  expectUnavailable,
  relist,
  failRead,
} from "./agent-conversation-tab-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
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

describe("a conversation that loses its computer or changes its sides", () => {
  it("draws no frame of the notice when a hidden tab is shown again", async () => {
    pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    await openedFeed(0);
    view.rerender(tabTile(handle, false));
    // A computer joins meanwhile, and the relay, which has none while the tab
    // is hidden, says how it stands.
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    view.rerender(tabTile(handle, false));
    await settleLegendList();
    // What it holds now is what its first frame shows.
    expect(view.container.textContent).not.toContain(UNAVAILABLE_NOTICE);
    const records: MutationRecord[] = [];
    const changes = new MutationObserver((delivered) => {
      records.push(...delivered);
    });
    changes.observe(view.container, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
    });

    view.rerender(tabTile(handle, true));
    await openedFeed(1);
    await settleLegendList();

    // Every text the tab has drawn since, also one it has replaced.
    records.push(...changes.takeRecords());
    const drawn = records.flatMap((record) => [
      record.oldValue,
      ...[...record.addedNodes].map((node) => node.textContent),
    ]);
    changes.disconnect();
    expect(drawn.filter((text) => text?.includes(UNAVAILABLE_NOTICE))).toEqual(
      [],
    );
    expectNotice("");
  });

  describe("sides that change after the tab has read", () => {
    /** A page shown, a thread found, and the read for the new sides out. */
    async function replacementOut() {
      const replacement = deferred<PairReadAnswerFixture>();
      pairReadFixture.pages = [
        pageAt([sent(101, "Page row")], 101),
        replacement.promise,
      ];
      const { handle, view } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      act(() => addThreads(handle, 1));
      await reads(2);
      return { replacement, handle, view };
    }

    it("keeps the old sides' messages until the new sides' page is in, and then draws that alone", async () => {
      const { replacement } = await replacementOut();
      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("");

      await act(async () => {
        replacement.resolve(pageAt([sent(102, "New sides' row")], 102));
        await replacement.promise;
      });
      await settleLegendList();

      expect(screen.getByText("New sides' row")).toBeTruthy();
      expect(screen.queryByText("Page row")).toBeNull();
      expectNotice("");
    });

    interface Loss {
      readonly replacement: Deferred<PairReadAnswerFixture>;
      readonly handle: OpenEpicStoreHandle;
      readonly view: RenderResult;
    }

    it.each([
      {
        how: "the session is lost",
        fail: () => {
          act(() =>
            useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
          );
          act(() =>
            useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []),
          );
          return Promise.resolve();
        },
      },
      {
        how: "the last computer goes",
        fail: async ({ replacement, handle, view }: Loss) => {
          relist(handle, view, []);
          await failRead(replacement);
          relist(handle, view, ["host-a"]);
        },
      },
    ])(
      "asks for the new sides' page again when $how and comes back",
      async ({ fail }) => {
        const loss = await replacementOut();
        pairReadFixture.pages = [onlyPage("Page row")];

        await fail(loss);
        await reads(3);

        expect(screen.getByText("Page row")).toBeTruthy();
        expectNotice("");
        expect(pairReadFixture.requests[2]?.before).toBeNull();
        // The page's own feed, and never the whole one.
        const tail = await openedFeed(1);
        expect(tail.readSinceCursor()).toEqual(pairCursor(101));
        expect(openerCalls.calls).toHaveLength(2);
      },
    );

    it.each([
      {
        how: "every computer fails",
        fail: ({ replacement }: Loss) => failRead(replacement),
      },
      {
        how: "the cloud answers unavailable",
        fail: async ({ replacement }: Loss) => {
          await act(async () => {
            replacement.resolve(REFUSED_PAIRS);
            await replacement.promise;
          });
        },
      },
    ])(
      "goes to the whole feed, which says it is loading, with nothing of the pages drawn when $how",
      async ({ fail }) => {
        const loss = await replacementOut();

        await fail(loss);
        await wholeFeed(1);
        await publish();

        expect(screen.queryByText("Page row")).toBeNull();
        expectNotice("Loading this task's messages…");
        expect(pairReadFixture.requests).toHaveLength(2);
      },
    );

    it("goes to the whole feed, which says it is loading, with nothing of the pages drawn when the new sides are too many chats", async () => {
      pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
      const { handle } = setup(true, true);
      await reads(1);
      await openedFeed(0);

      act(() => addThreads(handle, 10));
      await wholeFeed(1);
      await publish();

      expect(screen.queryByText("Page row")).toBeNull();
      expectNotice("Loading this task's messages…");
      expect(pairReadFixture.requests).toHaveLength(1);
    });

    it("waits still, in a tab that never read a page, when the session is lost", async () => {
      pairReadFixture.pages = [
        deferred<PairReadPageFixture>().promise,
        deferred<PairReadPageFixture>().promise,
        onlyPage("Page row"),
      ];
      const { handle } = setup(true, true);
      await reads(1);
      act(() => addThreads(handle, 1));
      await reads(2);

      act(() =>
        useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
      );
      act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
      await reads(3);

      expect(screen.getByText("Page row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(3);
    });
  });

  describe("a tab that has nobody to ask for a while", () => {
    /** Forty messages, `Row 60` to `Row 99`, with older ones left to read. */
    const rows = Array.from({ length: 40 }, (_, index) =>
      sent(60 + index, `Row ${String(60 + index)}`),
    );
    const firstPage: PairReadPageFixture = {
      ...pageAt(rows, 99),
      next: pairPosition(50),
    };
    /** A message only the whole feed holds: shown while it is what is read. */
    const wholeRow = sent(120, "Whole row");

    /** The first page in, its feed open and one live message past it. */
    async function pagesOpen() {
      pairReadFixture.pages = [firstPage];
      const { handle, view } = setup(true, true);
      await reads(1);
      const feed = await openedFeed(0);
      act(() => feed.handlers.onEvent(liveMessage("Live row")));
      await publish();
      expect(screen.getByText("Live row")).toBeTruthy();
      return { handle, view, feed };
    }

    /** The whole feed, the second stream of the tile, holding `wholeRow`. */
    async function wholeShown(): Promise<void> {
      await catchUpWith(
        await wholeFeed(1),
        [...rows, liveMessage("Live row"), wholeRow],
        120,
      );
      expect(screen.getByText("Whole row")).toBeTruthy();
    }

    /** Every computer has failed, and the whole feed is shown. */
    async function allFailed() {
      const opened = await pagesOpen();
      act(() => opened.feed.handlers.onStatus("unreachable"));
      await wholeShown();
      return opened;
    }

    it.each([
      {
        loss: "its last computer",
        lose: (handle: OpenEpicStoreHandle, view: RenderResult) => {
          configureFeed([], [], "host-a", false);
          view.rerender(tile(handle));
          endStreams();
        },
        restore: (handle: OpenEpicStoreHandle, view: RenderResult) => {
          configureFeed(["host-a"], ["host-a"], "host-a", false);
          view.rerender(tile(handle));
        },
      },
      {
        loss: "its session",
        lose: () => {
          act(() =>
            useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
          );
        },
        restore: () => {
          act(() =>
            useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []),
          );
        },
      },
    ])(
      "keeps its rows without $loss, and follows on from its cursor after",
      async ({ lose, restore }) => {
        const { handle, view } = await pagesOpen();

        lose(handle, view);
        await settleLegendList();
        expectUnavailable();
        expect(screen.getByText("Row 99")).toBeTruthy();
        expect(screen.getByText("Live row")).toBeTruthy();
        expect(openerCalls.closes[0]).toHaveBeenCalled();
        expect(openerCalls.calls).toHaveLength(1);

        restore(handle, view);
        const back = await openedFeed(1);
        await settleLegendList();

        expect(back.readSinceCursor()).toEqual(pairCursor(110));
        expectNotice("");
        expect(screen.getByText("Live row")).toBeTruthy();
        expect(pairReadFixture.requests).toHaveLength(1);
        // Both streams are the pair's own: the whole feed starts from nothing.
        expect(openerCalls.calls).toHaveLength(2);
      },
    );

    it("asks nobody again and draws no new list when a tab on the whole feed is hidden and shown", async () => {
      const { handle, view } = await allFailed();
      const row = screen.getByText("Whole row");

      view.rerender(tabTile(handle, false));
      await advanceLegendListTime(60_000);
      view.rerender(tabTile(handle, true));
      await advanceLegendListTime(60_000);

      expect(screen.getByText("Whole row")).toBe(row);
      expect(pairReadFixture.requests).toHaveLength(1);
      expect(openerCalls.calls).toHaveLength(2);
    });
  });
});
