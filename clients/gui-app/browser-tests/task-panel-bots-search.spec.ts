import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

async function openBots(
  page: Page,
  drawer: boolean,
  extra: string,
): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?thread=1&drawer=${drawer ? "1" : "0"}${extra}`,
  );
  await expect(page.getByTestId("task-panel-bots-search-input")).toBeVisible();
  await nextFrames(page, 4);
}

test.describe("Bots panel task search on desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("replaces title and message results, marks snippets, and Escape restores the list", async ({
    page,
  }) => {
    await openBots(page, false, "");
    const input = page.getByTestId("task-panel-bots-search-input");
    await expect(
      page.getByTestId("task-panel-bots-search-results"),
    ).toHaveCount(0);
    await expect(page.getByTestId("task-panel-bots-search-result")).toHaveCount(
      0,
    );

    let reachedSearch = false;
    for (let step = 0; step < 12 && !reachedSearch; step += 1) {
      await page.keyboard.press("Tab");
      reachedSearch = await input.evaluate(
        (node) => node === document.activeElement,
      );
    }
    expect(reachedSearch).toBe(true);
    await page.keyboard.type("review");
    await expect(
      page
        .getByTestId("task-panel-bots-search-result")
        .filter({ hasText: "Review thread" }),
    ).toBeVisible();
    // A worker is no result: the panel lists none, so its search finds none.
    await expect(
      page
        .getByTestId("task-panel-bots-search-result")
        .filter({ hasText: "Release reviewer" }),
    ).toHaveCount(0);

    await input.fill("");
    await input.focus();
    await page.keyboard.type("needle");
    const hit = page.getByTestId("task-panel-bots-search-message");
    await expect(hit).toBeVisible();
    await expect(hit.locator("mark")).toHaveText("needle");
    await expect(page.getByTestId("task-panel-bots-search-result")).toHaveCount(
      1,
    );

    await input.press("Escape");
    await expect(input).toHaveValue("");
    await expect(
      page.getByTestId("task-panel-bots-search-results"),
    ).toHaveCount(0);
    await expect(
      page.getByText("Release helper", { exact: true }),
    ).toBeVisible();
  });
});

test.describe("Bots panel task search for what a bot said", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("finds the bot's reply on a host that searches replies, and opens the bot's chat at it", async ({
    page,
  }, testInfo) => {
    await openBots(page, false, "&search=1.1&theme=dark");
    await page.getByTestId("task-panel-bots-search-input").fill("shipped");
    const result = page.getByTestId("task-panel-bots-search-result");
    await expect(result).toHaveCount(1);
    await expect(result).toContainText("Release helper");
    const hit = page.getByTestId("task-panel-bots-search-message");
    await expect(hit).toBeVisible();
    await expect(hit).toHaveAttribute(
      "aria-label",
      "From the bot: The release shipped to every region",
    );
    await expect(hit.locator("span").first()).toHaveText("Bot");
    await expect(hit.locator("mark")).toHaveText("shipped");
    await page.screenshot({
      path: testInfo.outputPath("bots-search-reply-dark.png"),
    });

    await hit.click();
    await page.waitForFunction(
      () =>
        window.__taskPanelProbe
          ?.openedTiles()
          .some((tile) => tile.endsWith(":task-panel-tabs-bot")) ?? false,
    );
  });

  test("does not claim no messages match on a host that cannot search replies", async ({
    page,
  }) => {
    await openBots(page, false, "");
    await page.getByTestId("task-panel-bots-search-input").fill("shipped");
    await expect(
      page.getByText("No bots or threads match your search."),
    ).toBeVisible();
    await expect(page.getByText("…and no messages match.")).toHaveCount(0);
    await expect(
      page.getByTestId("task-panel-bots-search-message"),
    ).toHaveCount(0);
  });
});

test.describe("Bots panel task search in the phone drawer", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("keeps a touch-sized hit target and scrolls the last result into view", async ({
    page,
  }) => {
    await openBots(page, true, "");
    const input = page.getByTestId("task-panel-bots-search-input");
    const inputBox = await input.boundingBox();
    if (inputBox === null) throw new Error("search input has no layout box");
    expect(inputBox.height).toBeGreaterThanOrEqual(43.5);
    await input.focus();
    await page.keyboard.type("needle");
    const result = page.getByTestId("task-panel-bots-search-result").last();
    const message = page.getByTestId("task-panel-bots-search-message");
    await expect(message).toBeVisible();
    const box = await message.boundingBox();
    if (box === null) throw new Error("message hit has no layout box");
    expect(box.height).toBeGreaterThanOrEqual(43.5);

    for (const row of await page
      .getByTestId("task-panel-bots-search-result")
      .all()) {
      const rowBox = await row.locator(":scope > button").boundingBox();
      if (rowBox === null) throw new Error("result row has no layout box");
      expect(rowBox.height).toBeGreaterThanOrEqual(43.5);
    }
    await result.scrollIntoViewIfNeeded();
    await expect(result).toBeInViewport({ ratio: 0.9 });
    await expect(message.locator("mark")).toHaveText("needle");
    await page.getByTestId("task-panel-bots-search-input").press("Escape");
    await expect(page.getByTestId("task-panel-bots-search-input")).toHaveValue(
      "",
    );
    await expect(
      page.getByTestId("task-panel-bots-search-results"),
    ).toHaveCount(0);
    await expect(
      page.getByText("Release helper", { exact: true }),
    ).toBeVisible();
  });

  test("scrolls the last of many results above a shrunken viewport and leaves it the hit target", async ({
    page,
  }) => {
    await openBots(page, true, "");
    const input = page.getByTestId("task-panel-bots-search-input");
    await input.focus();
    await page.keyboard.type("many");
    const results = page.getByTestId("task-panel-bots-search-result");
    await expect(results).toHaveCount(15);
    // An open on-screen keyboard that resizes the page, as Android's does.
    await page.setViewportSize({ width: 390, height: 400 });
    const message = results
      .last()
      .getByTestId("task-panel-bots-search-message");
    await message.scrollIntoViewIfNeeded();
    await expect(message).toBeInViewport({ ratio: 1 });
    const box = await message.boundingBox();
    if (box === null) throw new Error("the last message hit has no layout box");
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    const hitIsTarget = await message.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const top = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return top !== null && node.contains(top);
    });
    expect(hitIsTarget).toBe(true);
  });
});

const CONDUCTORS = 400;

/** The mounted results' boxes, top to bottom, with their buttons' boxes. */
async function resultBoxes(page: Page) {
  return page.getByTestId("task-panel-bots-search-result").evaluateAll((rows) =>
    rows.map((row) => {
      const rect = row.getBoundingClientRect();
      const button = row.querySelector(":scope > button");
      const buttonRect = button?.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        buttonTop: buttonRect?.top ?? Number.NaN,
        buttonBottom: buttonRect?.bottom ?? Number.NaN,
        position: Number(row.getAttribute("aria-posinset")),
      };
    }),
  );
}

async function searchConductors(page: Page, drawer: boolean): Promise<void> {
  await openBots(page, drawer, `&conductors=${String(CONDUCTORS)}`);
  await page.getByTestId("task-panel-bots-search-input").focus();
  await page.keyboard.type("Conductor");
  await expect(
    page
      .getByRole("region", { name: "Results" })
      .getByText(String(CONDUCTORS), {
        exact: true,
      }),
  ).toBeVisible();
}

async function expectResultsSpacedOneApart(page: Page): Promise<void> {
  // The list also keeps the last result mounted, far below the window.
  const boxes = (await resultBoxes(page)).filter(
    (box) => box.position !== CONDUCTORS,
  );
  expect(boxes.length).toBeGreaterThan(3);
  for (let index = 1; index < boxes.length; index += 1) {
    const above = boxes[index - 1];
    const below = boxes[index];
    // Consecutive mounted results: no overlap, and the buttons 1px apart.
    expect(below.position).toBe(above.position + 1);
    expect(below.top).toBeGreaterThanOrEqual(above.bottom - 0.5);
    expect(below.buttonTop - above.buttonBottom).toBeCloseTo(1, 0);
  }
}

test.describe("Bots panel search over hundreds of matches in the phone drawer", () => {
  test.use({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("draws a window of results laid out as the unvirtualised list was, and reaches the last", async ({
    page,
  }) => {
    await searchConductors(page, true);
    const results = page.getByTestId("task-panel-bots-search-result");
    const mounted = await results.count();
    expect(mounted).toBeGreaterThan(3);
    expect(mounted).toBeLessThan(CONDUCTORS / 4);
    await expectResultsSpacedOneApart(page);

    const heading = await page
      .getByRole("region", { name: "Results" })
      .getByText("Results", { exact: true })
      .boundingBox();
    const first = await results.first().boundingBox();
    if (heading === null || first === null) throw new Error("no layout box");
    expect(heading.y + heading.height).toBeLessThanOrEqual(first.y + 0.5);

    // Tab from a result lands on the next one, which the list mounts for it.
    const firstButton = results.first().locator(":scope > button");
    await firstButton.focus();
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const row = document.activeElement?.closest(
        '[data-testid="task-panel-bots-search-result"]',
      );
      return row === null || row === undefined
        ? null
        : Number(row.getAttribute("aria-posinset"));
    });
    expect(focused).toBe(2);
    await expect(results.nth(1).locator(":scope > button")).toBeInViewport();

    // Rows measure as they mount and the end moves under the scroll, so a
    // person keeps scrolling until the last result is whole.
    const scroller = page.getByTestId("task-panel-view-bots");
    const lastName = `Conductor ${String(CONDUCTORS - 1).padStart(4, "0")}`;
    let previousHeight = -1;
    await expect
      .poll(async () => {
        const state = await scroller.evaluate((node, name) => {
          node.scrollTop = node.scrollHeight;
          const row = [
            ...node.querySelectorAll(
              '[data-testid="task-panel-bots-search-result"]',
            ),
          ].find((candidate) => candidate.textContent.includes(name));
          return {
            height: node.scrollHeight,
            whole:
              row !== undefined &&
              row.getBoundingClientRect().bottom <=
                node.getBoundingClientRect().bottom,
          };
        }, lastName);
        // Whole, and the list's length did not move since the last look.
        const settled = state.whole && state.height === previousHeight;
        previousHeight = state.height;
        return settled;
      })
      .toBe(true);
    const last = results.filter({ hasText: lastName });
    await expect(last).toHaveCount(1);
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await results.count()).toBeLessThan(CONDUCTORS / 4);
  });
});

test.describe("Bots panel search over hundreds of matches on desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("spaces results one pixel apart without overlap", async ({ page }) => {
    await searchConductors(page, false);
    expect(
      await page.getByTestId("task-panel-bots-search-result").count(),
    ).toBeLessThan(CONDUCTORS / 4);
    await expectResultsSpacedOneApart(page);
  });
});

test("partial message search and Retry fit the narrow panel", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await openBots(page, false, "");
  await page.getByTestId("task-panel-bots-search-input").fill("indexing");
  const alert = page.getByText("Some hosts could not be searched.");
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(alert).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(page.getByText("…and no messages match.")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("partial-320.png") });
  const box = await retry.boundingBox();
  const note = await alert.boundingBox();
  expect(
    box && note && box.x >= note.x + note.width && box.x + box.width <= 260,
  ).toBe(true);
});
