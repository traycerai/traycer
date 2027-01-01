import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The git "Changed files" panel in real Chrome. A list of more than 100 files
// draws only the rows near the screen, inside the one scroller it shares with
// its sticky headers and the lists around it. What jsdom cannot decide is here:
// that the right rows fill the screen wherever it is scrolled, that headers
// stay stuck, that the keyboard walks over rows that were not drawn, and that
// the view holds still when a list or the panel changes around the reader.

declare global {
  interface Window {
    __git?: {
      readonly mount: () => void;
      readonly touch: (repo: string, index: number, insertions: number) => void;
      readonly addFiles: (repo: string, paths: ReadonlyArray<string>) => void;
      readonly setCount: (repo: string, count: number) => void;
      readonly openDiff: (repo: string, path: string) => void;
      readonly dropped: () => string | null;
    };
  }
}

/** A screenful with its margins, far under the 500 files of the long lists. */
const DRAWN_ROW_LIMIT = 150;

interface SeenRow {
  readonly path: string;
  /** From the top of the scroller's box. */
  readonly y: number;
}

interface View {
  /** The file rows on screen, top to bottom, headers not counted. */
  readonly rows: ReadonlyArray<SeenRow>;
  /** Heights on screen where neither a file row nor a sticky header is. */
  readonly blank: ReadonlyArray<number>;
}

async function mountPanel(page: Page, query: string): Promise<void> {
  // Room beside the panel, so a row's tooltip never covers the rows.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`${fixture("git-changes-long-list")}${query}`);
  await page.waitForFunction(() => window.__git !== undefined);
  await page.evaluate(() => {
    window.__git?.mount();
  });
}

async function open(page: Page, query: string): Promise<void> {
  await mountPanel(page, query);
  await expect(page.getByTestId("git-flat-file-list").first()).toBeVisible();
  await nextFrames(page, 3);
}

function row(page: Page, path: string): Locator {
  return page.getByTestId(`file-row-${path}`);
}

function drawnRows(scope: Locator): Locator {
  return scope.locator('[data-testid^="file-row-"]');
}

async function rowHeight(list: Locator): Promise<number> {
  return (await boxOf(drawnRows(list).first())).height;
}

/** What the reader sees, sampled down the scroller by hit testing. */
function readView(scroller: Locator): Promise<View> {
  return scroller.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const rows = new Map<string, number>();
    const blank: number[] = [];
    // The scroller's own bottom padding is left out.
    for (let y = box.top + 2; y < box.bottom - 6; y += 8) {
      const hit = document.elementFromPoint(box.left + 40, y);
      if (hit !== null && hit.closest(".sticky") !== null) continue;
      const found = hit?.closest('[data-testid^="file-row-"]') ?? null;
      if (found === null) {
        blank.push(Math.round(y - box.top));
        continue;
      }
      const path = (found.getAttribute("data-testid") ?? "").slice(
        "file-row-".length,
      );
      rows.set(path, Math.round(found.getBoundingClientRect().top - box.top));
    }
    return { rows: [...rows].map(([path, y]) => ({ path, y })), blank };
  });
}

/** Where in the scroller's content a list begins. */
async function listTop(scroller: Locator, list: Locator): Promise<number> {
  const listBox = await boxOf(list);
  const scrollerBox = await boxOf(scroller);
  const scrollTop = await scroller.evaluate((node) => node.scrollTop);
  return listBox.y - scrollerBox.y + scrollTop;
}

function listRow(list: Locator, index: number): Locator {
  return list.locator(`:scope > [data-index="${String(index)}"]`);
}

/** A short list already has all its rows. Only the browser needs to finish. */
async function jumpTo(
  scroller: Locator,
  top: number,
  fresh: Locator | null,
): Promise<void> {
  if (fresh) await expect(fresh).not.toBeAttached();
  await scroller.evaluate(
    (node, target) =>
      new Promise<void>((resolve) => {
        node.addEventListener("scrollend", () => resolve(), { once: true });
        node.scrollTop = target;
      }),
    top,
  );
  if (fresh) await expect(fresh).toBeAttached();
}

async function jumpToRow(
  scroller: Locator,
  list: Locator,
  index: number,
): Promise<void> {
  const top = (await listTop(scroller, list)) + index * (await rowHeight(list));
  await jumpTo(scroller, top, listRow(list, index));
}

/**
 * A render still draws the previous two committed ranges. Prove three
 * separate commits away from the old row before returning to any requested
 * finish, which might itself have been in that history.
 */
async function scrollFar(
  scroller: Locator,
  list: Locator,
  gone: { row: Locator; index: number },
  finish: number | null,
): Promise<void> {
  const viewport = await scroller.elementHandle();
  const reserved = finish === null ? [gone.index] : [gone.index, finish];
  const jump = async (final: number | null): Promise<void> => {
    // Pick and write together so an intervening render cannot mount the witness.
    const target = await list.evaluate(
      (node, { viewport, reserved, final }) => {
        const rows = node.querySelectorAll<HTMLElement>(
          ":scope > [data-index]",
        );
        const height = rows[0].getBoundingClientRect().height;
        const count = Number(rows[0].getAttribute("aria-setsize"));
        const offset =
          viewport.getBoundingClientRect().top -
          node.getBoundingClientRect().top;
        const drawn = new Set(
          Array.from(rows, (row) => Number(row.dataset.index)),
        );
        // GitWindowedFileRows overscans eight rows on each side. Allow
        // another row at each edge for rounding fractional row heights.
        const span = Math.ceil(viewport.clientHeight / height) + 2 * (8 + 1);
        const avoid = [...reserved, offset / height];
        let index = final;
        if (index === null) {
          for (let i = span; i + span < count; i += span) {
            if (
              !drawn.has(i) &&
              avoid.every((at) => Math.abs(i - at) >= span)
            ) {
              index = i;
              break;
            }
          }
        }
        if (index === null || drawn.has(index))
          throw new Error("No fresh row for the jump");
        viewport.scrollTop += index * height - offset;
        return index;
      },
      { viewport, reserved, final },
    );
    await expect(listRow(list, target)).toBeAttached();
    reserved.push(target);
  };

  for (let step = 0; step < 3; step++) await jump(null);
  await expect(gone.row).not.toBeAttached();
  if (finish !== null) await jump(finish);
}

/**
 * Waits for the screen to be full, then holds each row on it to the place its
 * own number gives it in the list: `module-00042.ts` is 42 rows down.
 */
async function expectRightRows(
  scroller: Locator,
  list: Locator,
  folder: string,
): Promise<ReadonlyArray<number>> {
  await expect.poll(async () => (await readView(scroller)).blank).toEqual([]);
  const view = await readView(scroller);
  const origin = await listTop(scroller, list);
  const scrollTop = await scroller.evaluate((node) => node.scrollTop);
  const height = await rowHeight(list);
  const numbers = view.rows.map((seen) => {
    const match = /module-(\d+)\.ts$/.exec(seen.path);
    if (match === null || !seen.path.startsWith(`${folder}/`)) {
      throw new Error(`${seen.path} is not a file of ${folder}/`);
    }
    return Number(match[1]);
  });
  expect(numbers.length).toBeGreaterThan(10);
  view.rows.forEach((seen, index) => {
    expect(
      Math.abs(seen.y + scrollTop - origin - numbers[index] * height),
      `${seen.path} at scrollTop ${String(scrollTop)}`,
    ).toBeLessThanOrEqual(1);
  });
  return numbers;
}

function focusedRow(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.activeElement
        ?.closest('[data-testid^="file-row-"]')
        ?.getAttribute("data-testid") ?? null,
  );
}

function sourcePath(index: number): string {
  return `src/module-${String(index).padStart(5, "0")}.ts`;
}

test("the Git tree distinguishes folders from files and leaves room for names", async ({
  page,
}) => {
  await mountPanel(page, "?layout=tree&files=50");
  const tree = page.getByTestId("git-pierre-file-tree");
  const folder = tree.locator('button[data-item-path="src/"]:visible').first();
  const file = tree.locator(`button[data-item-path="${sourcePath(0)}"]`);
  const label = '[data-item-section="content"]';
  const fontSize = (node: HTMLElement | SVGElement) =>
    Number.parseFloat(getComputedStyle(node).fontSize);
  await expect(folder).toBeVisible();
  expect
    .soft(await folder.locator(label).evaluate(fontSize))
    .toBeLessThan(await file.locator(label).evaluate(fontSize));
  await expect
    .soft(folder.locator('[data-item-section="icon"]'))
    .toHaveCSS("opacity", "0.55");

  // Chromium can paint a native gutter even when the pseudo-element
  // reports 2px. Check the space it actually takes away from file names.
  const scroller = tree.locator("[data-file-tree-virtualized-scroll]");
  const metrics = await scroller.evaluate((element) => {
    if (!(element instanceof HTMLElement))
      throw new Error("Missing tree scroller");
    return {
      gutter: element.offsetWidth - element.clientWidth,
      width: getComputedStyle(element, "::-webkit-scrollbar").width,
      border: getComputedStyle(element, "::-webkit-scrollbar-thumb")
        .borderLeftWidth,
    };
  });
  expect(metrics.gutter).toBeLessThanOrEqual(2);
  expect(metrics.width).toBe("2px");
  expect(metrics.border).toBe("0px");
});

test("a 500-file list draws only the rows near the screen, the right ones wherever it is scrolled", async ({
  page,
}) => {
  await open(page, "?files=500");
  const scroller = page.getByTestId("git-single-repo-changes");
  const list = scroller.getByTestId("git-flat-file-list");
  const range = await scroller.evaluate(
    (node) => node.scrollHeight - node.clientHeight,
  );

  const origin = await listTop(scroller, list);
  const height = await rowHeight(list);
  const halfView = await scroller.evaluate((node) => node.clientHeight / 2);
  for (const fraction of [0.25, 0.6, 1, 0.1, 0]) {
    const top = Math.round(range * fraction);
    const middle = Math.floor((top + halfView - origin) / height);
    await jumpTo(scroller, top, listRow(list, middle));
    const numbers = await expectRightRows(scroller, list, "src");
    expect(await drawnRows(scroller).count()).toBeLessThan(DRAWN_ROW_LIMIT);
    if (fraction === 0) expect(numbers[0]).toBe(0);
    if (fraction === 1) expect(numbers.at(-1)).toBe(499);
  }
  // Rows out of sight keep their room, so the scrollbar spans all 500.
  expect((await boxOf(list)).height).toBeCloseTo(
    500 * (await rowHeight(list)),
    0,
  );
});

test("rows not drawn take the height a row has at the current font size", async ({
  page,
}) => {
  await open(page, "?files=500");
  const list = page.getByTestId("git-flat-file-list");
  const expectWholeHeight = async (): Promise<void> => {
    const height = await rowHeight(list);
    await expect
      .poll(async () => Math.abs((await boxOf(list)).height - 500 * height))
      .toBeLessThanOrEqual(1);
  };
  await expectWholeHeight();

  // The interface's font size setting writes the root size.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
  });
  await expect.poll(() => rowHeight(list)).toBe(30);
  await expectWholeHeight();
});

test("module and section headers stay stuck deep inside a windowed list", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=500");
  const scroller = page.getByTestId("git-module-groups");

  for (const [folder, index] of [
    ["big", 450],
    ["second", 150],
  ] as const) {
    const module = page.getByTestId(`git-module-group-submodule-${folder}`);
    const list = module.getByTestId("git-flat-file-list");
    await jumpToRow(scroller, list, index);
    await expectRightRows(scroller, list, folder);

    const view = await boxOf(scroller);
    const moduleHeader = await boxOf(
      page.getByTestId(`git-module-header-${folder}`),
    );
    const sectionHeader = await boxOf(
      module
        .getByRole("button", { name: /^Changes section/ })
        .locator("xpath=ancestor::*[contains(@class,'sticky')][1]"),
    );
    expect(Math.abs(moduleHeader.y - view.y)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(sectionHeader.y - (moduleHeader.y + moduleHeader.height)),
    ).toBeLessThanOrEqual(1);
  }
});

test("Tab and Shift+Tab from a focused row scrolled far away walk file by file, skipping none", async ({
  page,
}) => {
  await open(page, "?files=500");
  const scroller = page.getByTestId("git-single-repo-changes");
  const list = scroller.getByTestId("git-flat-file-list");
  await row(page, sourcePath(10)).getByRole("button").focus();

  // The focused file and its neighbours can be present before Tab scrolls.
  const returned = row(page, sourcePath(20));
  for (const step of [
    { key: "Tab", index: 11, fromFar: true },
    { key: "Tab", index: 12, fromFar: false },
    { key: "Tab", index: 13, fromFar: false },
    { key: "Tab", index: 14, fromFar: true },
    { key: "Shift+Tab", index: 13, fromFar: true },
    { key: "Shift+Tab", index: 12, fromFar: false },
    { key: "Shift+Tab", index: 11, fromFar: false },
    { key: "Shift+Tab", index: 10, fromFar: false },
    { key: "Shift+Tab", index: 9, fromFar: true },
  ]) {
    if (step.fromFar) {
      await scrollFar(
        scroller,
        list,
        { row: row(page, sourcePath(30)), index: 30 },
        null,
      );
      await expect(returned).not.toBeAttached();
    }
    await page.keyboard.press(step.key);
    if (step.fromFar) await expect(returned).toBeAttached();
    const path = sourcePath(step.index);
    await expect.poll(() => focusedRow(page)).toBe(`file-row-${path}`);
    await expect(row(page, path)).toBeInViewport();
  }
});

test("a focused row stays drawn and focused when the window loses focus", async ({
  page,
}) => {
  await open(page, "?files=500");
  const scroller = page.getByTestId("git-single-repo-changes");
  const list = scroller.getByTestId("git-flat-file-list");
  const button = row(page, sourcePath(10)).getByRole("button");
  await button.focus();
  // What a window losing focus sends: the row stays the active element.
  await button.dispatchEvent("focusout");

  await scrollFar(
    scroller,
    list,
    { row: row(page, sourcePath(30)), index: 30 },
    null,
  );

  await expect(button).toBeFocused();
});

test("Tab into a long list from outside it lands on its first or last file", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=500");
  const scroller = page.getByTestId("git-module-groups");
  const big = page.getByTestId("git-module-group-submodule-big");
  const list = big.getByTestId("git-flat-file-list");

  // Forward from the stuck section header, past its bundle button.
  await scrollFar(
    scroller,
    list,
    { row: row(page, "big/module-00010.ts"), index: 10 },
    null,
  );
  await big.getByRole("button", { name: /^Changes section/ }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect
    .poll(() => focusedRow(page))
    .toBe("file-row-big/module-00000.ts");

  await expect(listRow(list, 10)).toBeAttached();

  // Backward from the header after the list, with the list's end off screen.
  const nearEnd = listRow(list, 490);
  await expect(nearEnd).not.toBeAttached();
  await page.getByTestId("git-module-header-second").focus();
  await expect(nearEnd).toBeAttached();
  await scrollFar(scroller, list, { row: nearEnd, index: 490 }, null);
  await page.keyboard.press("Shift+Tab");
  await expect
    .poll(() => focusedRow(page))
    .toBe("file-row-big/module-00499.ts");
  await expect(nearEnd).toBeAttached();
});

test("collapsing a module above keeps the lower list filled", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=150");
  const scroller = page.getByTestId("git-module-groups");
  const bigList = page
    .getByTestId("git-module-group-submodule-big")
    .getByTestId("git-flat-file-list");
  const secondList = page
    .getByTestId("git-module-group-submodule-second")
    .getByTestId("git-flat-file-list");
  // The end of the big list, with the start of the one below on screen.
  await jumpToRow(scroller, bigList, 140);
  await expect(row(page, "second/module-00000.ts")).toBeInViewport();
  const height = await rowHeight(secondList);

  const bigHeader = page.getByTestId("git-module-header-big");
  await bigHeader.click();
  await expect(bigHeader).toHaveAttribute("aria-expanded", "false");
  // Off the panel, so no hover card covers the rows.
  await page.mouse.move(900, 790);
  const view = await boxOf(scroller);
  await expect
    .poll(async () => {
      const last = (await readView(scroller)).rows.at(-1);
      return (
        last !== undefined &&
        last.path.startsWith("second/") &&
        last.y + 2 * height >= view.height
      );
    })
    .toBe(true);

  // Reading on: the lower list knows that it moved up.
  await jumpToRow(scroller, secondList, 100);
  await expectRightRows(scroller, secondList, "second");
});

test("files added above, with a diff open, do not move the rows the reader sees", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=500");
  const scroller = page.getByTestId("git-module-groups");
  const list = page
    .getByTestId("git-module-group-submodule-big")
    .getByTestId("git-flat-file-list");
  await jumpToRow(scroller, list, 250);
  await page.evaluate(() => {
    window.__git?.openDiff("big", "big/module-00260.ts");
  });
  const active = row(page, "big/module-00260.ts").getByRole("button");
  await expect(active).toHaveAttribute("aria-current", "true");
  await expectRightRows(scroller, list, "big");
  const before = await readView(scroller);

  // In a short list above the reader's, then in the reader's own list.
  for (const [repo, count] of [
    ["root", 20],
    ["big", 200],
  ] as const) {
    const height = await scroller.evaluate((node) => node.scrollHeight);
    await page.evaluate(
      ([target, length]) => {
        window.__git?.addFiles(
          target,
          Array.from(
            { length },
            (_, index) =>
              `${target}/added-${String(index).padStart(3, "0")}.ts`,
          ),
        );
      },
      [repo, count] as const,
    );
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollHeight))
      .toBeGreaterThan(height);
    await nextFrames(page, 4);

    expect(await readView(scroller)).toEqual(before);
  }
  await expect(active).toHaveAttribute("aria-current", "true");
});

test("hiding the panel and showing it again keeps the position and the rows", async ({
  page,
}) => {
  await open(page, "?files=500");
  const scroller = page.getByTestId("git-single-repo-changes");
  const list = scroller.getByTestId("git-flat-file-list");
  await jumpToRow(scroller, list, 250);
  await expectRightRows(scroller, list, "src");
  const before = await readView(scroller);
  const scrollTop = await scroller.evaluate((node) => node.scrollTop);

  const panel = page.getByTestId("panel");
  await panel.evaluate((node) => {
    node.style.display = "none";
  });
  await nextFrames(page, 3);
  // A watcher update reaches the list while it has no layout.
  await page.evaluate(() => {
    window.__git?.touch("root", 260, 7);
  });
  await nextFrames(page, 3);
  await panel.evaluate((node) => {
    node.style.display = "";
  });
  await nextFrames(page, 4);

  await expect.poll(() => readView(scroller)).toEqual(before);
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(scrollTop);
});

test("a panel hidden straight after a scroll comes back where it was, with its rows", async ({
  page,
}) => {
  // The list reads the scroller once more shortly after a scroll, on a timer.
  await page.clock.install();
  await open(page, "?files=500");
  const scroller = page.getByTestId("git-single-repo-changes");
  const list = scroller.getByTestId("git-flat-file-list");
  await jumpToRow(scroller, list, 250);
  const panel = page.getByTestId("panel");

  // Hidden as the scroll arrives, so that reading finds no layout.
  const scrollTop = await scroller.evaluate(
    (node, panelNode) =>
      new Promise<number>((resolve) => {
        if (!(panelNode instanceof HTMLElement)) throw new Error("no panel");
        node.addEventListener(
          "scroll",
          () => {
            const top = node.scrollTop;
            panelNode.style.display = "none";
            resolve(top);
          },
          { once: true },
        );
        node.scrollTop += 240;
      }),
    await panel.elementHandle(),
  );
  await page.clock.runFor(500);
  await panel.evaluate((node) => {
    node.style.display = "";
  });
  await nextFrames(page, 4);
  // Watcher updates after it is back, enough of them that no row is still
  // drawn for having been on screen before.
  for (const insertions of [7, 8]) {
    await page.evaluate((count) => {
      window.__git?.touch("root", 265, count);
    }, insertions);
    await nextFrames(page, 3);
  }

  await expectRightRows(scroller, list, "src");
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(scrollTop);
});

test("a list crossing 100 files and back keeps the reader's place, focus and marks", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=100");
  const scroller = page.getByTestId("git-module-groups");
  const list = page
    .getByTestId("git-module-group-submodule-big")
    .getByTestId("git-flat-file-list");
  const staged = page
    .getByTestId("git-module-group-root")
    .getByRole("button", { name: /^Staged/ });
  const secondHeader = page.getByTestId("git-module-header-second");
  await staged.click();
  await secondHeader.click();
  await jumpTo(
    scroller,
    (await listTop(scroller, list)) + 50 * (await rowHeight(list)),
    null,
  );
  const focused = row(page, "big/module-00060.ts").getByRole("button");
  await focused.focus();
  await page.evaluate(() => {
    window.__git?.openDiff("big", "big/module-00062.ts");
  });
  const active = row(page, "big/module-00062.ts").getByRole("button");
  // At 100 files every row is drawn.
  await expect(drawnRows(list)).toHaveCount(100);
  await expectRightRows(scroller, list, "big");
  const before = await readView(scroller);

  const expectKept = async (): Promise<void> => {
    await nextFrames(page, 4);
    // Within a pixel: one row is 22.5px, and the browser scrolls by it in
    // whole pixels.
    await expect
      .poll(async () => {
        const view = await readView(scroller);
        return (
          view.blank.length === 0 &&
          view.rows.length === before.rows.length &&
          view.rows.every(
            (seen, index) =>
              seen.path === before.rows[index].path &&
              Math.abs(seen.y - before.rows[index].y) <= 1,
          )
        );
      })
      .toBe(true);
    await expect(focused).toBeFocused();
    await expect(active).toHaveAttribute("aria-current", "true");
    await expect(staged).toHaveAttribute("aria-expanded", "false");
    await expect(secondHeader).toHaveAttribute("aria-expanded", "false");
  };

  // One file more takes the list over the line, first below the reader, then
  // above, where the view has to move by a row to stay still.
  for (const added of ["big/zz-new.ts", "big/added.ts"]) {
    await page.evaluate((path) => {
      window.__git?.addFiles("big", [path]);
    }, added);
    await expect.poll(() => drawnRows(list).count()).toBeLessThan(100);
    await expectKept();

    await page.evaluate(() => {
      window.__git?.setCount("big", 100);
    });
    await expect(drawnRows(list)).toHaveCount(100);
    await expectKept();
  }
});

test("clearing a filter on a 5,000-file list mounts only the near rows on the way", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=5000");
  // A name the fuzzy filter finds in no other file.
  await page.evaluate(() => {
    window.__git?.addFiles("big", ["big/zzqxkv.ts"]);
  });
  const filter = page.getByLabel("Filter submodules and files");
  await filter.fill("zzqxkv");
  await expect(drawnRows(page.getByTestId("git-module-groups"))).toHaveCount(1);

  // Every row that is ever put on the page, also one taken off again at once.
  const watch = await page.evaluateHandle(() => {
    const rows = new Set<Element>();
    const collect = (records: ReadonlyArray<MutationRecord>): void => {
      for (const record of records) {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (!(node instanceof Element)) continue;
          const selector = '[data-testid^="file-row-"]';
          if (node.matches(selector)) rows.add(node);
          node.querySelectorAll(selector).forEach((found) => rows.add(found));
        }
      }
    };
    const observer = new MutationObserver(collect);
    observer.observe(document.body, { childList: true, subtree: true });
    return { rows, collect, observer };
  });
  // The endpoints mount even on a list that has not drawn its range yet.
  const restored = row(page, "second/module-00005.ts");
  await expect(restored).not.toBeAttached();
  await filter.press("Escape");
  await expect(restored).toBeAttached();

  const mounted = await watch.evaluate((seen) => {
    seen.collect(seen.observer.takeRecords());
    return seen.rows.size;
  });
  expect(mounted).toBeGreaterThan(30);
  expect(mounted).toBeLessThan(300);
});

test("a row dragged with the mouse stays through Tab, a far scroll and a touch elsewhere, and drops its file", async ({
  page,
}) => {
  await open(page, "?files=500&dnd=1");
  const scroller = page.getByTestId("git-single-repo-changes");
  const list = scroller.getByTestId("git-flat-file-list");
  const held = row(page, sourcePath(10));
  const from = await centreOf(held);
  const to = await centreOf(page.getByTestId("drop-target"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });

  // Focus moves on, so only the press is left to keep the row.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect.poll(() => focusedRow(page)).toBe(`file-row-${sourcePath(12)}`);
  await scrollFar(
    scroller,
    list,
    { row: row(page, sourcePath(30)), index: 30 },
    400,
  );
  await expect(held).toHaveCount(1);
  // A finger on another row, as on a touch laptop, does not take its place.
  await row(page, sourcePath(405)).dispatchEvent("pointerdown", {
    pointerType: "touch",
  });
  await scrollFar(
    scroller,
    list,
    { row: row(page, sourcePath(405)), index: 405 },
    null,
  );
  await expect(held).toHaveCount(1);
  await page.mouse.up();

  await expect
    .poll(() => page.evaluate(() => window.__git?.dropped()))
    .toBe(sourcePath(10));
});

test("long and short lists say which file of how many each drawn row is", async ({
  page,
}) => {
  await open(page, "?shape=multi&files=500");
  const scroller = page.getByTestId("git-module-groups");
  const big = page.getByTestId("git-module-group-submodule-big");
  await jumpToRow(scroller, big.getByRole("list"), 250);
  // The root's lists are Staged, then Changes.
  const short = page
    .getByTestId("git-module-group-root")
    .getByRole("list")
    .nth(1);

  for (const [list, total] of [
    [short, 30],
    [big.getByRole("list"), 500],
  ] as const) {
    const items = await list.evaluate((node) =>
      [...node.children]
        .filter((child) => !child.hasAttribute("aria-hidden"))
        .map((child) => ({
          file: child
            .querySelector('[data-testid^="file-row-"]')
            ?.getAttribute("data-testid"),
          position: child.getAttribute("aria-posinset"),
          total: child.getAttribute("aria-setsize"),
        })),
    );
    expect(items.length).toBeGreaterThanOrEqual(30);
    expect(items.length).toBeLessThan(150);
    for (const item of items) {
      const number = Number(/module-(\d+)\.ts$/.exec(item.file ?? "")?.[1]);
      expect(item).toMatchObject({
        position: String(number + 1),
        total: String(total),
      });
    }
    // The browser reads them as items of the list, each holding its button.
    await expect(list.getByRole("listitem")).toHaveCount(items.length);
    await expect(list.getByRole("listitem").getByRole("button")).toHaveCount(
      items.length,
    );
  }
});
