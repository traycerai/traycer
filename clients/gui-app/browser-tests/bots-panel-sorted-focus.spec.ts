import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// Under a sort a row changes place by itself, when its chat is active or is
// renamed. Chrome blurs an element the DOM moves, so another row crossing the
// focused one could drop the person's place in the list.

declare global {
  interface Window {
    __sortedFocusProbe?: {
      readonly setOrdering: (ordering: {
        readonly field: "updated" | "name";
        readonly direction: "asc" | "desc";
      }) => void;
      readonly setShowWorkers: (show: boolean) => void;
      readonly touch: (chatId: string) => void;
      readonly rename: (chatId: string, title: string) => void;
    };
  }
}

interface Crossing {
  readonly kind: "bot" | "thread";
  readonly sort: "Last updated" | "Name";
  readonly focused: string;
  readonly mover: { readonly id: string; readonly name: string };
  /** The mover's new name; under Last updated it is active instead. */
  readonly renamed: string | null;
  /** Where the list stands, with both of the mover's places in view. */
  readonly scrollTop: number;
}

const CROSSINGS: ReadonlyArray<Crossing> = [
  {
    kind: "bot",
    sort: "Last updated",
    focused: "Bot 03",
    mover: { id: "bot-06", name: "Bot 06" },
    renamed: null,
    scrollTop: 0,
  },
  {
    kind: "bot",
    sort: "Name",
    focused: "Bot 06",
    mover: { id: "bot-08", name: "Bot 08" },
    renamed: "Bot 03 again",
    scrollTop: 70,
  },
  {
    kind: "thread",
    sort: "Last updated",
    focused: "Thread 02",
    mover: { id: "thread-04", name: "Thread 04" },
    renamed: null,
    scrollTop: 500,
  },
  {
    kind: "thread",
    sort: "Name",
    focused: "Thread 02",
    mover: { id: "thread-04", name: "Thread 04" },
    renamed: "Thread 00 again",
    scrollTop: 500,
  },
];

function row(page: Page, name: string): Locator {
  return page.getByRole("button", { name, exact: true });
}

async function topOf(locator: Locator): Promise<number> {
  return (await boxOf(locator)).y;
}

for (const showWorkers of [false, true]) {
  for (const crossing of CROSSINGS) {
    const { kind, sort, focused, mover, renamed, scrollTop } = crossing;
    test(`a focused ${kind} row keeps focus and the list its place when a ${sort} sort moves another row across it, Show workers ${showWorkers ? "on" : "off"}`, async ({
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
      const placed = await list.evaluate((element) => element.scrollTop);
      expect(placed).toBe(scrollTop);
      expect(await topOf(row(page, mover.name))).toBeGreaterThan(
        await topOf(row(page, focused)),
      );

      await page.evaluate(
        ({ id, title }) => {
          if (title === null) window.__sortedFocusProbe?.touch(id);
          else window.__sortedFocusProbe?.rename(id, title);
        },
        { id: mover.id, title: renamed },
      );
      const moved = row(page, renamed ?? mover.name);
      await expect
        .poll(
          async () => (await topOf(moved)) < (await topOf(row(page, focused))),
        )
        .toBe(true);
      await nextFrames(page, 4);

      await expect(moved).toBeInViewport({ ratio: 1 });
      await expect(row(page, focused)).toBeFocused();
      expect(await list.evaluate((element) => element.scrollTop)).toBe(placed);
    });
  }
}
