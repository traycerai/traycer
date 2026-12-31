import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// Under a sort a row changes place by itself, when its chat is active or is
// renamed. Chrome blurs an element the DOM moves, and a row that lands above
// the view pushes the rows in it down, so either could cost the person their
// place in the list.

declare global {
  interface Window {
    __sortedFocusProbe?: {
      readonly setOrdering: (ordering: {
        readonly field: "updated" | "name";
        readonly direction: "asc" | "desc";
      }) => void;
      readonly setShowWorkers: (show: boolean) => void;
      readonly touch: (chatId: string) => void;
      readonly setMinutesAgo: (chatId: string, minutes: number) => void;
      readonly rename: (chatId: string, title: string) => void;
    };
  }
}

interface Move {
  readonly what: string;
  readonly sort: "Last updated" | "Name";
  readonly focused: string;
  readonly mover: { readonly id: string; readonly name: string };
  /** The mover's new name; under Last updated it is active instead. */
  readonly renamed: string | null;
  /** The row the mover ends above, or `null` when it ends above the view. */
  readonly over: string | null;
  readonly scrollTop: number;
}

const MOVES: ReadonlyArray<Move> = [
  {
    what: "a bot crosses a focused bot to row one of a list at its top",
    sort: "Last updated",
    focused: "Bot 03",
    mover: { id: "bot-06", name: "Bot 06" },
    renamed: null,
    over: "Bot 00",
    scrollTop: 0,
  },
  {
    what: "a bot crosses a focused bot",
    sort: "Name",
    focused: "Bot 06",
    mover: { id: "bot-08", name: "Bot 08" },
    renamed: "Bot 03 again",
    over: "Bot 04",
    scrollTop: 70,
  },
  {
    what: "a thread crosses a focused thread",
    sort: "Last updated",
    focused: "Thread 02",
    mover: { id: "thread-04", name: "Thread 04" },
    renamed: null,
    over: "Thread 00",
    scrollTop: 500,
  },
  {
    what: "a thread crosses a focused thread",
    sort: "Name",
    focused: "Thread 02",
    mover: { id: "thread-04", name: "Thread 04" },
    renamed: "Thread 00 again",
    over: "Thread 01",
    scrollTop: 500,
  },
  {
    what: "the focused thread itself moves",
    sort: "Last updated",
    focused: "Thread 04",
    mover: { id: "thread-04", name: "Thread 04" },
    renamed: null,
    over: "Thread 00",
    scrollTop: 500,
  },
  {
    what: "a bot moves from below a focused bot to above the view",
    sort: "Last updated",
    focused: "Bot 05",
    mover: { id: "bot-08", name: "Bot 08" },
    renamed: null,
    over: null,
    scrollTop: 210,
  },
  {
    what: "the first bot in view moves above it",
    sort: "Last updated",
    focused: "Bot 05",
    mover: { id: "bot-03", name: "Bot 03" },
    renamed: null,
    over: null,
    scrollTop: 210,
  },
];

const WORKER_MOVE: Move = {
  what: "a worker crosses a focused worker",
  sort: "Last updated",
  focused: "Worker 00",
  mover: { id: "worker-01", name: "Worker 01" },
  renamed: null,
  over: "Worker 00",
  scrollTop: 500,
};

function row(page: Page, name: string): Locator {
  return page.getByRole("button", { name, exact: true });
}

async function topOf(locator: Locator): Promise<number> {
  return (await boxOf(locator)).y;
}

for (const showWorkers of [false, true]) {
  for (const move of showWorkers ? [...MOVES, WORKER_MOVE] : MOVES) {
    const { sort, focused, mover, renamed, over, scrollTop } = move;
    test(`focus and the rows in view stay when ${move.what}, by ${sort}, Show workers ${showWorkers ? "on" : "off"}`, async ({
      page,
    }) => {
      await page.goto(fixture("bots-panel-sorted-focus"));
      await page.waitForFunction(() => window.__sortedFocusProbe !== undefined);
      await page.evaluate(
        ({ byName, workers }) => {
          window.__sortedFocusProbe?.setOrdering(
            byName
              ? { field: "name", direction: "asc" }
              : { field: "updated", direction: "desc" },
          );
          window.__sortedFocusProbe?.setShowWorkers(workers);
        },
        { byName: sort === "Name", workers: showWorkers },
      );
      const list = page.getByTestId("bots-scrollport");
      await expect(row(page, "Bot 00")).toBeVisible();
      await nextFrames(page, 4);
      await list.evaluate((element, top) => {
        element.scrollTop = top;
      }, scrollTop);
      await expect(row(page, focused)).toBeInViewport({ ratio: 1 });
      await expect(row(page, mover.name)).toBeInViewport({ ratio: 1 });
      await row(page, focused).focus();
      await nextFrames(page, 4);
      expect(await list.evaluate((element) => element.scrollTop)).toBe(
        scrollTop,
      );
      const focusedTop = await topOf(row(page, focused));

      await page.evaluate(
        ({ id, title }) => {
          if (title === null) window.__sortedFocusProbe?.touch(id);
          else window.__sortedFocusProbe?.rename(id, title);
        },
        { id: mover.id, title: renamed },
      );
      const moved = row(page, renamed ?? mover.name);
      if (over === null) {
        await expect(moved).not.toBeInViewport();
        await nextFrames(page, 4);
        expect(await topOf(row(page, focused))).toBeCloseTo(focusedTop, 0);
      } else {
        await expect
          .poll(
            async () => (await topOf(moved)) < (await topOf(row(page, over))),
          )
          .toBe(true);
        await nextFrames(page, 4);
        await expect(moved).toBeInViewport({ ratio: 1 });
        expect(await list.evaluate((element) => element.scrollTop)).toBe(
          scrollTop,
        );
      }
      await expect(row(page, focused)).toBeFocused();
    });
  }

  test(`the top bot in view stays when the one above it falls below it, Show workers ${showWorkers ? "on" : "off"}`, async ({
    page,
  }) => {
    await page.goto(fixture("bots-panel-sorted-focus"));
    await page.waitForFunction(() => window.__sortedFocusProbe !== undefined);
    await page.evaluate((workers) => {
      window.__sortedFocusProbe?.setOrdering({
        field: "updated",
        direction: "desc",
      });
      window.__sortedFocusProbe?.setShowWorkers(workers);
    }, showWorkers);
    const list = page.getByTestId("bots-scrollport");
    const above = row(page, "Bot 04");
    const top = row(page, "Bot 05");
    await expect(top).toBeVisible();
    await nextFrames(page, 4);
    // The search bar stays over the list's top once the list is scrolled.
    await list.evaluate((element) => {
      element.scrollTop = 210;
    });
    await nextFrames(page, 4);
    const bar = await boxOf(page.getByTestId("task-panel-bots-search-bar"));
    const edge = bar.y + bar.height;
    await list.evaluate(
      (element, by) => {
        element.scrollTop += Math.ceil(by);
      },
      (await topOf(top)) - edge,
    );
    await nextFrames(page, 4);
    expect(Math.abs((await topOf(top)) - edge)).toBeLessThanOrEqual(1);
    const before = await topOf(top);

    await page.evaluate(() =>
      window.__sortedFocusProbe?.setMinutesAgo("bot-04", 6.5),
    );
    await expect
      .poll(async () => (await topOf(above)) > (await topOf(top)))
      .toBe(true);
    await nextFrames(page, 4);
    expect(await topOf(top)).toBeCloseTo(before, 0);
  });
}
