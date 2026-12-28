import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const TASK = fixture("migration-large-task") + "?mode=lesson";

async function openLesson(
  page: Page,
  url: string | undefined,
): Promise<Locator> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url ?? TASK);
  const dialog = page.getByRole("dialog", {
    name: /What changed in this task|Migrating your task/,
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function listOf(dialog: Locator): Promise<Locator> {
  const viewportWidth = await dialog.page().evaluate(() => window.innerWidth);
  if (viewportWidth <= 600) return dialog;
  const waiting = await dialog
    .getByRole("heading", { name: "Migrating your task" })
    .count();
  if (waiting > 0) {
    return dialog
      .locator("[data-old-row]")
      .first()
      .locator("xpath=ancestor::div[contains(@class, 'overflow-y-auto')][1]");
  }
  const panel = dialog.getByRole("tabpanel");
  if ((await panel.count()) > 0) {
    const inner = panel.locator("div.overflow-y-auto:visible").last();
    return (await inner.count()) > 0 ? inner : panel;
  }
  return dialog.locator("div.overflow-y-auto:visible").last();
}

function chatButton(dialog: Locator, name: string): Locator {
  return dialog.getByRole("button", { name, exact: true });
}

function workerRow(dialog: Locator, name: string): Locator {
  return chatButton(dialog, name);
}

async function rowCount(dialog: Locator): Promise<number> {
  return (await listOf(dialog)).locator("button[aria-pressed]").count();
}

async function scrollTo(dialog: Locator, fraction: number): Promise<void> {
  await (
    await listOf(dialog)
  ).evaluate((element, ratio) => {
    element.scrollTop = (element.scrollHeight - element.clientHeight) * ratio;
  }, fraction);
  await nextFrames(dialog.page(), 2);
}

async function scrollUntilRowsAreVisible(
  dialog: Locator,
  name: string,
  count: number,
): Promise<Locator> {
  const rows = chatButton(dialog, name);
  for (let step = 0; step <= 40; step += 1) {
    await scrollTo(dialog, step / 40);
    if ((await rows.count()) !== count) continue;
    const listBounds = await boxOf(await listOf(dialog));
    const rowBounds = await Promise.all(
      Array.from({ length: count }, (_, at) => boxOf(rows.nth(at))),
    );
    if (
      rowBounds.every(
        (bounds) =>
          bounds.y >= listBounds.y &&
          bounds.y + bounds.height <= listBounds.y + listBounds.height,
      )
    ) {
      return rows;
    }
  }
  throw new Error(`${name} did not scroll into view on both list sides`);
}

async function assertRowsAtThreePoints(dialog: Locator): Promise<void> {
  const list = await listOf(dialog);
  const hits = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const points = [
      bounds.top + 24,
      bounds.top + bounds.height / 2,
      bounds.bottom - 24,
    ];
    return points.flatMap((y) => {
      return [0.25, 0.75].map((ratio) => {
        const hit = document.elementFromPoint(
          bounds.left + bounds.width * ratio,
          y,
        );
        return {
          empty: Boolean(hit?.closest("[data-rows-out-of-sight]")),
        };
      });
    });
  });
  expect(hits).toHaveLength(6);
  expect(
    hits.every(({ empty }) => !empty),
    JSON.stringify(hits),
  ).toBe(true);
}

async function assertRowReachable(
  dialog: Locator,
  name: string,
  occurrence: number,
): Promise<void> {
  const row = chatButton(dialog, name).nth(occurrence);
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport();
  const isRowAtPoint = await row.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    return hit?.closest("button[aria-pressed]") === element;
  });
  expect(isRowAtPoint).toBe(true);
}

async function assertNowHalfHasNoBareGaps(
  dialog: Locator,
  half: "Now" | "After",
): Promise<void> {
  const list = await listOf(dialog);
  const coverage = await list.evaluate((element, side) => {
    const bounds = element.getBoundingClientRect();
    const rows = element.querySelectorAll<HTMLElement>(
      `[role="group"][aria-label="${side}"] button[aria-pressed], [role="group"][aria-label="${side}"] button[aria-expanded]`,
    );
    const archivedLines = [
      ...element.querySelectorAll<HTMLElement>("p"),
    ].filter((line) => line.textContent.includes("archived"));
    const boxes = [...rows, ...archivedLines]
      .map((item) => item.getBoundingClientRect())
      .filter((box) => box.bottom > bounds.top && box.top < bounds.bottom)
      .map((box) => ({
        top: Math.max(box.top, bounds.top),
        bottom: Math.min(box.bottom, bounds.bottom),
      }))
      .sort((left, right) => left.top - right.top);
    const first = boxes.at(0);
    const last = boxes.at(-1);
    return {
      firstGap: first === undefined ? bounds.height : first.top - bounds.top,
      lastGap: last === undefined ? bounds.height : bounds.bottom - last.bottom,
      gaps: boxes.slice(1).map((box, index) => {
        const previous = boxes.at(index);
        return box.top - (previous?.bottom ?? box.top);
      }),
    };
  }, half);
  expect(coverage.firstGap, JSON.stringify(coverage)).toBeLessThanOrEqual(36);
  expect(coverage.lastGap, JSON.stringify(coverage)).toBeLessThanOrEqual(36);
  expect(
    coverage.gaps.every((gap) => gap <= 32),
    JSON.stringify(coverage),
  ).toBe(true);
}

async function assertMatchingRowsLevel(dialog: Locator): Promise<void> {
  const gaps = await dialog.evaluate((element) => {
    const positions = new Map<string, number[]>();
    for (const button of element.querySelectorAll<HTMLButtonElement>(
      "button[aria-pressed]",
    )) {
      const name = button.querySelector("span.truncate")?.textContent.trim();
      if (name === undefined || name === "") continue;
      const rows = positions.get(name) ?? [];
      rows.push(button.getBoundingClientRect().top);
      positions.set(name, rows);
    }
    return [...positions.values()]
      .filter((rows) => rows.length === 2)
      .map(([before, now]) => Math.abs(before - now));
  });
  expect(gaps.length).toBeGreaterThan(0);
  expect(gaps.every((gap) => gap <= 1)).toBe(true);
}

async function assertChangedWorkerPairLevel(dialog: Locator): Promise<void> {
  const before = dialog.getByRole("group", { name: "Before" });
  const now = dialog.getByRole("group", { name: "Now" });
  const oldBot = before.getByRole("button", { name: "Bot 0", exact: true });
  const oldWorker = before.getByRole("button", {
    name: "Worker 200",
    exact: true,
  });
  const newBot = now.getByRole("button", { name: "Worker 200", exact: true });
  await expect(oldBot).toBeInViewport();
  await expect(oldWorker).toBeInViewport();
  await expect(newBot).toBeInViewport();
  const [oldBotBounds, oldWorkerBounds, newBotBounds] = await Promise.all(
    [oldBot, oldWorker, newBot].map(boxOf),
  );
  expect(Math.abs(oldBotBounds.y - newBotBounds.y)).toBeLessThanOrEqual(1);
  expect(oldWorkerBounds.y).toBeGreaterThan(oldBotBounds.y);
}

async function showAllLargeWorkers(dialog: Locator): Promise<void> {
  const more = dialog.getByRole("button", { name: /^Show \d+ more$/ });
  await expect(more.first()).toBeVisible();
  await more.first().click();
  await expect(more).toHaveCount(0);
}

async function openAllLargeWorkers(dialog: Locator): Promise<void> {
  await dialog.getByRole("button", { name: "340 chats inside" }).click();
  await showAllLargeWorkers(dialog);
}

async function isAt(
  target: Locator,
  point: { readonly x: number; readonly y: number },
): Promise<boolean> {
  return target.evaluate((element, at) => {
    return element.contains(document.elementFromPoint(at.x, at.y));
  }, point);
}

async function dragRowToMakeBot(page: Page, row: Locator): Promise<void> {
  const start = await boxOf(row);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    start.x + start.width / 2 + 12,
    start.y + start.height / 2 + 8,
  );
  const target = page.getByText("Drop here to make it a bot", { exact: true });
  await expect(target).toBeVisible();
  const point = await boxOf(target);
  const centre = {
    x: point.x + point.width / 2,
    y: point.y + point.height / 2,
  };
  await page.mouse.move(centre.x, centre.y);
  await expect.poll(() => isAt(target, centre)).toBe(true);
  await nextFrames(page, 3);
  await page.mouse.up();
}

function makeBotQuestion(page: Page): Locator {
  return page.getByRole("dialog", { name: /Make .Worker 200. a bot\?/ });
}

function makeBotQuestionFor(page: Page, worker: number): Locator {
  return page.getByRole("dialog", {
    name: new RegExp(`Make .Worker ${String(worker)}. a bot\\?`),
  });
}

async function waitForRoleChangeSupport(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.__largeTask.roleRequests()))
    .toContainEqual({ method: "supported", chatIds: [] });
}

test("the open 340-worker group draws readable rows at the top, middle and end under the 120-row limit", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await expect(dialog.getByText("690 chats")).toBeVisible();
  await expect(dialog.getByText("100 bots, 596 workers")).toBeVisible();
  await dialog.getByRole("button", { name: "340 chats inside" }).click();
  await expect(dialog.getByText("850 archived").last()).toBeVisible();
  await showAllLargeWorkers(dialog);
  await nextFrames(page, 2);
  for (const fraction of [0, 0.5, 1, 0.5, 0]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await assertNowHalfHasNoBareGaps(dialog, "Now");
    await assertMatchingRowsLevel(dialog);
    if (fraction === 0) {
      await assertRowReachable(dialog, "Bot 0", 0);
      await assertRowReachable(dialog, "Bot 0", 1);
    }
    if (fraction === 1) {
      await assertRowReachable(dialog, "Bot 93", 0);
      await assertRowReachable(dialog, "Bot 99", 0);
    }
  }
});

test("every long group can be open while scrolling the whole task", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  for (let stop = 0; stop <= 40; stop += 1) {
    await scrollTo(dialog, stop / 40);
    const folds = dialog.locator(
      'button[aria-expanded="false"]:not([aria-haspopup])',
    );
    while ((await folds.count()) > 0) {
      await folds.first().click();
      expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    }
    await assertRowsAtThreePoints(dialog);
    await assertNowHalfHasNoBareGaps(dialog, "Now");
  }
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await assertNowHalfHasNoBareGaps(dialog, "Now");
  }
});

test("the 340-worker bot alone stays virtualized through its full open list", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.onlyLargeBot());
  await openAllLargeWorkers(dialog);
  for (const fraction of [0, 0.5, 1, 0.5, 0]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await assertNowHalfHasNoBareGaps(dialog, "Now");
    await assertMatchingRowsLevel(dialog);
    if (fraction === 0) {
      await assertRowReachable(dialog, "Worker 1", 0);
      await assertRowReachable(dialog, "Worker 1", 1);
    }
    if (fraction === 1) {
      await assertRowReachable(dialog, "Worker 340", 0);
      await assertRowReachable(dialog, "Worker 340", 1);
    }
  }
});

test("an unsearched Worker 200 names its place in each long list", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const rows = await scrollUntilRowsAreVisible(dialog, "Worker 200", 2);
  await expect(rows.nth(0)).toHaveAccessibleDescription(/row 200 of 340/);
  await expect(rows.nth(1)).toHaveAccessibleDescription(/row 200 of 340/);
});

test("the row at 200 stays searchable on both sides, becomes a bot, and stays visible in the phone form", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  await waitForRoleChangeSupport(page);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const matches = workerRow(dialog, "Worker 200");
  await expect(matches).toHaveCount(2);
  await expect(matches.nth(0)).toBeInViewport();
  await expect(matches.nth(1)).toBeInViewport();
  await assertMatchingRowsLevel(dialog);
  const change = dialog.getByRole("button", {
    name: "Change to… Worker 200",
  });
  await change.click();
  await page.getByRole("option", { name: "Make bot…" }).click();
  const question = makeBotQuestion(page);
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Make bot" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__largeTask.roleRequests()))
    .toContainEqual({ method: "change", chatIds: ["worker-200"] });
  await page.evaluate(() => window.__largeTask.makeBot("worker-200"));
  await expect(matches).toHaveCount(2);
  await expect(matches.nth(0)).toBeInViewport();
  await expect(matches.nth(1)).toBeInViewport();
  await expect(matches.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(matches.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(matches.nth(1)).toHaveAccessibleDescription(/a bot/);
  await assertChangedWorkerPairLevel(dialog);

  await page.evaluate(() => {
    window.__largeTask.updateTitle("worker-201", "Worker 201 revision");
  });
  await expect(search).toHaveValue("Worker 200");
  await expect(matches).toHaveCount(2);
  await expect(matches.nth(0)).toBeInViewport();
  await expect(matches.nth(1)).toBeInViewport();
  await expect(matches.nth(1)).toHaveAccessibleDescription(/a bot/);
  await assertChangedWorkerPairLevel(dialog);

  await page.setViewportSize({ width: 390, height: 844 });
  await nextFrames(page, 2);
  await expect(dialog.getByRole("tablist")).toBeVisible();
  await expect(dialog.getByRole("tab", { name: /^Now/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(1);
  await expect(chatButton(dialog, "Worker 200")).toBeInViewport();
  await expect(chatButton(dialog, "Worker 200")).toHaveAccessibleDescription(
    /a bot/,
  );
  await expect(dialog.getByRole("tab", { name: /^Now/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const phoneBox = await dialog
    .getByRole("button", { name: "Worker 200", exact: true })
    .evaluate((element) => {
      const { y } = element.getBoundingClientRect();
      return { y };
    });
  expect(phoneBox.y).toBeGreaterThanOrEqual(0);

  await search.fill("");
  const unfilteredRow = chatButton(dialog, "Worker 200");
  await expect(unfilteredRow).toHaveCount(1);
  await expect(unfilteredRow).toHaveAttribute("aria-pressed", "true");
});

test("the first dictated text enters Find a chat and searches the lesson", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.focus();
  await page.keyboard.insertText("Worker 200");
  await expect(search).toHaveValue("Worker 200");
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(2);
});

test("a scrolled-into-view row can be pulled to make it a bot", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  await waitForRoleChangeSupport(page);
  await expect(workerRow(dialog, "Worker 200")).toHaveCount(0);
  const rows = await scrollUntilRowsAreVisible(dialog, "Worker 200", 2);
  const row = rows.nth(1);
  await expect(row).toBeVisible();
  await dragRowToMakeBot(page, row);
  const question = makeBotQuestion(page);
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Make bot" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__largeTask.roleRequests()))
    .toContainEqual({ method: "change", chatIds: ["worker-200"] });
});

test("pulling Worker 340 keeps going while the list scrolls away from it", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.onlyLargeBot());
  await openAllLargeWorkers(dialog);
  await scrollTo(dialog, 1);
  const list = await listOf(dialog);
  const row = workerRow(dialog, "Worker 340").nth(1);
  await expect(row).toBeInViewport();
  const start = await boxOf(row);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    start.x + start.width / 2 + 12,
    start.y + start.height / 2 + 8,
  );
  const target = page.getByText("Drop here to make it a bot", { exact: true });
  await expect(target).toBeVisible();
  await page.mouse.wheel(
    0,
    -(await list.evaluate((element) => element.scrollHeight)),
  );
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBe(0);
  await expect(row).not.toBeInViewport();
  await expect(target).toBeVisible();
  const point = await boxOf(target);
  const centre = {
    x: point.x + point.width / 2,
    y: point.y + point.height / 2,
  };
  await page.mouse.move(centre.x, centre.y);
  await expect.poll(() => isAt(target, centre)).toBe(true);
  await nextFrames(page, 3);
  await page.mouse.up();
  const question = makeBotQuestionFor(page, 340);
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Make bot" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__largeTask.roleRequests()))
    .toContainEqual({ method: "change", chatIds: ["worker-340"] });
});

test("a focused chat survives a fresh list after earlier rows are removed", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const matches = await scrollUntilRowsAreVisible(dialog, "Worker 200", 2);
  const focused = matches.first();
  await focused.focus();
  await expect(focused).toBeFocused();
  await scrollTo(dialog, 1);
  await expect(matches).toHaveCount(1);
  await expect(focused).not.toBeInViewport();

  await page.evaluate(() => window.__largeTask.removeFirstWorkers(199));

  await expect(matches).toHaveCount(1);
  await expect(focused).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(chatButton(dialog, "Worker 201").first()).toBeFocused();
});

test("Tab from a focused row offscreen moves to the next row", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const matches = await scrollUntilRowsAreVisible(dialog, "Worker 200", 2);
  const focused = matches.first();
  await focused.focus();
  await scrollTo(dialog, 1);
  await expect(focused).not.toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(chatButton(dialog, "Worker 201").first()).toBeFocused();
});

test("a typed search stays in place for a list update", async ({ page }) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const list = await listOf(dialog);
  const before = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
    return element.scrollTop;
  });
  await page.evaluate(() => {
    window.__largeTask.updateTitle("worker-200", "Worker 200 search revision");
  });
  await expect(search).toHaveValue("Worker 200");
  await expect(chatButton(dialog, "Worker 200 search revision")).toHaveCount(2);
  expect(
    Math.abs((await list.evaluate((element) => element.scrollTop)) - before),
  ).toBeLessThanOrEqual(1);
});

test("fifty updates keep the large list in place without a search", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const matches = await scrollUntilRowsAreVisible(dialog, "Worker 200", 2);
  const list = await listOf(dialog);
  const onScreen = matches.last();
  const before = await boxOf(onScreen);
  const scrollTop = await list.evaluate((element) => element.scrollTop);
  for (let update = 1; update <= 25; update += 1) {
    await page.evaluate((version) => {
      window.__largeTask.updateTitle(
        "worker-339",
        `Worker 339 far revision ${String(version)}`,
      );
    }, update);
  }
  for (let update = 1; update <= 25; update += 1) {
    await page.evaluate((version) => {
      window.__largeTask.updateTitle(
        "worker-200",
        `Worker 200 revision ${String(version)}`,
      );
    }, update);
  }
  const current = workerRow(dialog, "Worker 200 revision 25").last();
  await expect(current).toBeInViewport();
  expect(Math.abs((await boxOf(current)).y - before.y)).toBeLessThanOrEqual(2);
  expect(
    Math.abs((await list.evaluate((element) => element.scrollTop)) - scrollTop),
  ).toBeLessThanOrEqual(1);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
  await assertRowsAtThreePoints(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
});

test("folding a group above the window keeps lower pairs level", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const group = dialog.getByRole("button", { name: "340 workers" });
  await group.click();
  await expect(
    dialog.getByRole("button", { name: "340 chats inside" }),
  ).toBeVisible();
  await scrollTo(dialog, 0.65);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
  await assertRowsAtThreePoints(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
  await assertMatchingRowsLevel(dialog);
});

test("a two-line refusal above the window keeps lower pairs level", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    fixture("migration-large-task") + "?mode=lesson&longComputerName",
  );
  await page.setViewportSize({ width: 900, height: 600 });
  await openAllLargeWorkers(dialog);
  await page.evaluate(() => window.__largeTask.refuseLong("worker-20"));
  const refusal = dialog.getByRole("status").filter({ hasText: /offline/ });
  await expect(refusal).toHaveCount(1);
  expect((await boxOf(refusal)).height).toBeGreaterThan(20);
  const list = await listOf(dialog);
  const heightWithRefusal = await list.evaluate(
    (element) => element.scrollHeight,
  );
  await scrollTo(dialog, 0.65);
  await expect(refusal).not.toBeInViewport();
  const heightAfterRefusalLeavesSight = await list.evaluate(
    (element) => element.scrollHeight,
  );
  expect(
    Math.abs(heightAfterRefusalLeavesSight - heightWithRefusal),
  ).toBeLessThanOrEqual(1);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
  await assertRowsAtThreePoints(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
  await assertMatchingRowsLevel(dialog);
});

test("resizing at the middle and end does not leave empty list space", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  for (const fraction of [0.5, 1]) {
    await scrollTo(dialog, fraction);
    for (const size of [
      { width: 1280, height: 900 },
      { width: 1280, height: 1400 },
      { width: 900, height: 600 },
    ]) {
      await page.setViewportSize(size);
      await nextFrames(page, 2);
      expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
      await assertRowsAtThreePoints(dialog);
      await assertNowHalfHasNoBareGaps(dialog, "Now");
      await assertMatchingRowsLevel(dialog);
    }
  }
});

test("large letters keep the long rows filled and the matching pair level", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.addStyleTag({ content: "html { font-size: 24px; }" });
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
  }
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const rows = chatButton(dialog, "Worker 200");
  await expect(rows).toHaveCount(2);
  const boxes = await Promise.all([rows.nth(0), rows.nth(1)].map(boxOf));
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
});

test("a wait turns into the lesson with its lit row still in place", async ({
  page,
}) => {
  const waitUrl = fixture("migration-large-task") + "?mode=wait";
  for (const fraction of [0.5, 1]) {
    const dialog = await openLesson(page, waitUrl);
    await expect(
      dialog.getByRole("heading", { name: "Migrating your task" }),
    ).toBeVisible();
    await openAllLargeWorkers(dialog);
    const rows = await scrollUntilRowsAreVisible(dialog, "Worker 200", 2);
    const worker = rows.first();
    await worker.click();
    const list = await listOf(dialog);
    await scrollTo(dialog, fraction);
    const before = await list.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const rows = [
        ...element.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
      ]
        .map((row) => ({
          name: row.textContent.trim(),
          top: row.getBoundingClientRect().top,
        }))
        .filter(({ top }) => top >= bounds.top && top < bounds.bottom)
        .sort((left, right) => left.top - right.top);
      return {
        name: rows[0].name,
        top: rows[0].top - bounds.top,
      };
    });
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await expect(worker).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => window.__largeTask.turnIntoLesson());
    await expect(
      dialog.getByRole("heading", { name: "What changed in this task" }),
    ).toBeVisible();
    await nextFrames(page, 2);
    const after = await list.evaluate((element, name) => {
      const bounds = element.getBoundingClientRect();
      const row = [
        ...element.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
      ]
        .map((candidate) => ({
          name: candidate.textContent.trim(),
          top: candidate.getBoundingClientRect().top,
        }))
        .find((candidate) => candidate.name === name);
      return (row?.top ?? bounds.top) - bounds.top;
    }, before.name);
    expect(Math.abs(after - before.top)).toBeLessThanOrEqual(2);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await assertNowHalfHasNoBareGaps(dialog, "Now");
    await expect(worker).toHaveAttribute("aria-pressed", "true");
  }
});

test("a search that finds 300 keeps drawing real rows at the 120-row limit", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.nameMany(300));
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Bulk worker");
  await scrollTo(dialog, 0);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
  await expect(chatButton(dialog, "Bulk worker 1")).toHaveCount(2);
  await assertRowsAtThreePoints(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
  await scrollTo(dialog, 1);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
  await expect(chatButton(dialog, "Bulk worker 300")).toHaveCount(2);
  await assertRowsAtThreePoints(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
});

test("done and refused rows stay drawn behind Show more", async ({ page }) => {
  const dialog = await openLesson(page, undefined);
  await dialog.getByRole("button", { name: "340 chats inside" }).click();
  await page.evaluate(() => {
    window.__largeTask.markDone("worker-200");
    window.__largeTask.refuse("worker-250");
  });
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(2);
  await expect(chatButton(dialog, "Worker 250")).toHaveCount(2);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
});

test("200 changed chats remain reachable by scrolling while at most 120 rows are drawn", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.makeManyBots(200));
  await openAllLargeWorkers(dialog);
  const reached = new Set<number>();
  for (let step = 0; step <= 24; step += 1) {
    await scrollTo(dialog, step / 24);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    const names = await (
      await listOf(dialog)
    )
      .locator("button[aria-pressed]")
      .allTextContents();
    for (const name of names) {
      const match = /Worker (\d+)/.exec(name);
      if (match !== null) {
        const number = Number(match[1]);
        if (number <= 200) reached.add(number);
      }
    }
  }
  expect(reached.size).toBe(200);
});

test("removing a chat while it matches a search removes it from both sides", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(2);
  await page.evaluate(() => window.__largeTask.takeAway("worker-200"));
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(0);
});

test("Tab skips the list to the checkbox and reaches Continue without rows", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.focus();
  await page.keyboard.press("Tab");
  const skip = dialog.getByRole("button", { name: "Skip the list" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  const box = dialog.getByRole("checkbox", {
    name: "Don't show for other migrated tasks",
  });
  await expect(box).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
});

/** How much of the list in sight is empty, in px. Its foot is over the last rows. */
async function emptyInSight(dialog: Locator): Promise<number> {
  return dialog.evaluate((element) => {
    const list = element.getBoundingClientRect();
    return [...element.querySelectorAll("[data-rows-out-of-sight]")]
      .map((block) => block.getBoundingClientRect())
      .map(
        ({ top, bottom }) =>
          Math.min(bottom, list.bottom) - Math.max(top, list.top),
      )
      .filter((height) => height > 0)
      .reduce((sum, height) => sum + height, 0);
  });
}

/** With "Now" shown, or "After" in the wait. */
async function openAllOnPhone(
  page: Page,
  mode: "lesson" | "wait",
): Promise<Locator> {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=${mode}`,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await nextFrames(page, 2);
  await dialog.getByRole("tab", { name: /^Before/ }).click();
  await openAllLargeWorkers(dialog);
  await dialog.getByRole("tab", { name: /^(Now|After)/ }).click();
  return dialog;
}

test.describe("phone tabs", () => {
  test.use({ hasTouch: true });

  test("both tabs keep their scroll place and only draw readable rows", async ({
    page,
  }) => {
    const dialog = await openLesson(page, undefined);
    await page.setViewportSize({ width: 390, height: 844 });
    await nextFrames(page, 2);
    const before = dialog.getByRole("tab", { name: /^Before/ });
    const now = dialog.getByRole("tab", { name: /^Now/ });
    const tap = async (tab: Locator): Promise<void> => {
      const box = await boxOf(tab);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };

    await tap(before);
    await scrollTo(dialog, 0.8);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    const beforePlace = await (
      await listOf(dialog)
    ).evaluate((element) => element.scrollTop);
    await tap(now);
    await scrollTo(dialog, 0.65);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    const nowPlace = await (
      await listOf(dialog)
    ).evaluate((element) => element.scrollTop);
    await tap(before);
    await expect
      .poll(async () =>
        (await listOf(dialog)).evaluate((element) => element.scrollTop),
      )
      .toBe(beforePlace);
    await tap(now);
    await expect
      .poll(async () =>
        (await listOf(dialog)).evaluate((element) => element.scrollTop),
      )
      .toBe(nowPlace);
  });

  for (const mode of ["lesson", "wait"] as const) {
    test(`a far jump in the list of the ${mode} stays where it went, with its rows`, async ({
      page,
    }) => {
      const dialog = await openAllOnPhone(page, mode);
      for (const fraction of [0.5, 0.2, 0.7, 0.3]) {
        const wanted = await dialog.evaluate((element, part) => {
          const place = Math.round(
            (element.scrollHeight - element.clientHeight) * part,
          );
          element.scrollTop = place;
          return place;
        }, fraction);
        // It would go on jumping from frame to frame.
        for (let frame = 0; frame < 4; frame += 1) {
          await nextFrames(page, 1);
          expect(await dialog.evaluate((element) => element.scrollTop)).toBe(
            wanted,
          );
          expect(await emptyInSight(dialog)).toBe(0);
        }
      }
    });
  }

  test("a screen that grows, as when the keyboard closes, has its rows without a scroll", async ({
    page,
  }) => {
    const dialog = await openAllOnPhone(page, "lesson");
    await page.setViewportSize({ width: 390, height: 420 });
    await scrollTo(dialog, 0.5);
    const place = await dialog.evaluate((element) => element.scrollTop);
    await page.setViewportSize({ width: 390, height: 844 });
    await nextFrames(page, 2);
    expect(await dialog.evaluate((element) => element.scrollTop)).toBe(place);
    expect(await emptyInSight(dialog)).toBe(0);
  });

  test("a scrolled-into-view row opens its phone menu and Cancel returns focus", async ({
    page,
  }) => {
    const dialog = await openAllOnPhone(page, "lesson");
    await expect(workerRow(dialog, "Worker 200")).toHaveCount(0);
    const row = (
      await scrollUntilRowsAreVisible(dialog, "Worker 200", 1)
    ).first();
    await expect(row).toBeVisible();
    const point = await boxOf(row);
    await page.touchscreen.tap(
      point.x + point.width / 2,
      point.y + point.height / 2,
    );
    await page.getByRole("option", { name: "Make bot…" }).click();
    const question = makeBotQuestion(page);
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toBeFocused();
  });
});
