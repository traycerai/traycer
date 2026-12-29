import type {} from "./migration-large-task-globals";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const TASK = fixture("migration-large-task") + "?mode=lesson&largeBot";
const FULL_TASK = fixture("migration-large-task") + "?mode=lesson";

async function openLesson(
  page: Page,
  url: string | undefined,
): Promise<Locator> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url ?? TASK, { waitUntil: "commit" });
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

async function scrollTo(dialog: Locator, fraction: number): Promise<void> {
  await (
    await listOf(dialog)
  ).evaluate((element, ratio) => {
    element.scrollTop = (element.scrollHeight - element.clientHeight) * ratio;
  }, fraction);
  await nextFrames(dialog.page(), 2);
}

async function firstVisibleRow(
  list: Locator,
  side: "old" | "now",
): Promise<{
  readonly id: string;
  readonly y: number;
  readonly offsetTop: number;
}> {
  const row = await list.evaluate((element, rowSide) => {
    const bounds = element.getBoundingClientRect();
    const tabs = element
      .querySelector<HTMLElement>("[data-tabs-bar]")
      ?.getBoundingClientRect();
    const top = Math.max(bounds.top, tabs?.bottom ?? bounds.top);
    const attribute = rowSide === "old" ? "data-old-row" : "data-now-row";
    const visible = [
      ...element.querySelectorAll<HTMLElement>(`[${attribute}]`),
    ].find((item) => {
      const box = item.getBoundingClientRect();
      return box.top >= top && box.bottom <= bounds.bottom;
    });
    if (visible === undefined) return null;
    const id = visible.getAttribute(attribute);
    if (id === null) return null;
    const box = visible.getBoundingClientRect();
    return {
      id,
      y: box.top,
      offsetTop: visible.offsetTop,
    };
  }, side);
  if (row === null) throw new Error(`No ${side} row is in sight`);
  return row;
}

async function scrollUntilRowsAreVisible(
  dialog: Locator,
  name: string,
  count: number,
): Promise<Locator> {
  const rows = chatButton(dialog, name);
  await expect(rows).toHaveCount(count);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
  return rows;
}

async function assertVisibleRowsOrderedAndUncovered(
  dialog: Locator,
): Promise<void> {
  const list = await listOf(dialog);
  const sides = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return ["Before", "Now"].map((side) => {
      const selector = side === "Before" ? "[data-old-row]" : "[data-now-row]";
      const all = [...element.querySelectorAll<HTMLElement>(selector)];
      const rows = all.filter((row) => {
        const box = row.getBoundingClientRect();
        return box.top >= bounds.top && box.bottom <= bounds.bottom;
      });
      const ids = rows.map((row) => row.dataset.oldRow ?? row.dataset.nowRow);
      return {
        ids,
        allIds: all.map((row) => row.dataset.oldRow ?? row.dataset.nowRow),
        rows: rows.map((row, index) => {
          const box = row.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const hit = document.elementFromPoint(x, y);
          const previous =
            index === 0 ? null : rows[index - 1].getBoundingClientRect();
          return {
            covered: hit !== null && row.contains(hit),
            followsPrevious: previous === null || box.top >= previous.bottom,
          };
        }),
      };
    });
  });
  for (const side of sides) {
    expect(side.ids.length).toBeGreaterThanOrEqual(5);
    const start = side.allIds.indexOf(side.ids[0] ?? "");
    expect(side.allIds.slice(start, start + side.ids.length)).toEqual(side.ids);
    for (const row of side.rows) {
      expect(row.covered).toBe(true);
      expect(row.followsPrevious).toBe(true);
    }
  }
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
      if (name === undefined || !/^Bot \d+$/.test(name)) continue;
      const rows = positions.get(name) ?? [];
      rows.push(button.getBoundingClientRect().top);
      positions.set(name, rows);
    }
    return [...positions.values()]
      .filter((rows) => rows.length === 2)
      .map(([before, now]) => Math.abs(before - now));
  });
  expect(gaps.length).toBeGreaterThan(0);
  expect(
    gaps.every((gap) => gap <= 1),
    JSON.stringify(gaps),
  ).toBe(true);
}

async function assertRefusalPairStartsLevel(dialog: Locator): Promise<void> {
  const before = chatButton(dialog, "Worker 20").first();
  const now = chatButton(dialog, "Worker 20").nth(1);
  const [beforeBounds, nowBounds] = await Promise.all([
    boxOf(before),
    boxOf(now),
  ]);
  expect(Math.abs(beforeBounds.y - nowBounds.y)).toBeLessThanOrEqual(1);
  const refusal = dialog.getByRole("status").filter({ hasText: /offline/ });
  await expect(refusal).toBeVisible();
  const refusalBounds = await boxOf(refusal);
  const nextNow = chatButton(dialog, "Worker 21").nth(1);
  expect((await boxOf(nextNow)).y).toBeGreaterThanOrEqual(
    refusalBounds.y + refusalBounds.height,
  );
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

async function openAllLists(
  dialog: Locator,
  largeBotOnly: boolean,
): Promise<void> {
  if (largeBotOnly)
    await dialog.page().evaluate(() => window.__largeTask.onlyLargeBot());
  const phone = await dialog.page().evaluate(() => window.innerWidth <= 600);
  const sides = ["Before", "Now"] as const;
  for (const side of sides) {
    if (phone)
      await dialog
        .getByRole("tab", { name: side === "Now" ? /^(Now|After)/ : /^Before/ })
        .click();
    const group = dialog.getByRole("group", { name: side });
    for (;;) {
      const folds = group
        .locator("button[aria-expanded='false']")
        .filter({ hasText: /^\d+ (workers|threads|chats inside)$/ });
      if ((await folds.count()) === 0) break;
      await folds.first().click();
    }
    for (;;) {
      const more = group.getByRole("button", { name: /^Show \d+ more$/ });
      if ((await more.count()) === 0) break;
      await more.first().click();
    }
  }
}

async function openAllLargeWorkers(dialog: Locator): Promise<void> {
  await openAllLists(dialog, true);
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

async function openChatsWindow(page: Page, url: string): Promise<Locator> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url, { waitUntil: "commit" });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openPhoneLesson(page: Page, url: string): Promise<Locator> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url, { waitUntil: "commit" });
  const dialog = page.getByRole("dialog", {
    name: /What changed in this task|Migrating your task/,
  });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openSixtyWorkersOnPhone(dialog: Locator): Promise<void> {
  await dialog.getByRole("tab", { name: /^Now/ }).click();
  const fold = dialog.getByRole("button", { name: "340 workers" });
  await fold.click();
  await dialog.getByRole("button", { name: "Show 50 more" }).first().click();
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(60);
}

test.describe("phone search and role changes", () => {
  test.use({ hasTouch: true });

  test("clearing a refused phone search keeps Worker 200 and Try again in sight", async ({
    page,
  }) => {
    const dialog = await openPhoneLesson(page, TASK);
    await openSixtyWorkersOnPhone(dialog);
    const search = dialog.getByRole("searchbox", { name: "Find a chat" });
    await search.fill("Worker 200");
    await page.evaluate(() => window.__largeTask.refuse("worker-200"));
    await waitForRoleChangeSupport(page);
    const row = dialog.locator("[data-now-row='worker-200']");
    const retry = dialog.getByRole("button", { name: "Try again: Worker 200" });
    await expect(row).toBeVisible();
    await expect(retry).toBeVisible();
    for (let press = 0; press < 10; press += 1)
      await page.keyboard.press("Backspace");
    await page.waitForTimeout(300);
    await nextFrames(page, 2);
    await expect(search).toHaveValue("");
    await expect(dialog.getByRole("tab", { name: /^Now/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(row).toBeInViewport();
    await expect(retry).toBeInViewport();
    const [rowBox, retryBox, footerBox] = await Promise.all([
      boxOf(row),
      boxOf(retry),
      boxOf(dialog.getByRole("button", { name: "Continue" })),
    ]);
    expect(rowBox.y).toBeGreaterThanOrEqual(0);
    expect(retryBox.y + retryBox.height).toBeLessThanOrEqual(footerBox.y);
  });

  test("clearing a completed phone search keeps Worker 200 in sight", async ({
    page,
  }) => {
    const dialog = await openPhoneLesson(page, TASK);
    await openSixtyWorkersOnPhone(dialog);
    const search = dialog.getByRole("searchbox", { name: "Find a chat" });
    await search.fill("Worker 200");
    await page.evaluate(() => {
      window.__largeTask.makeBot("worker-200");
      window.__largeTask.markDone("worker-200");
    });
    await search.focus();
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(300);
    await nextFrames(page, 2);
    await expect(search).toHaveValue("");
    await expect(dialog.getByRole("tab", { name: /^Now/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const row = dialog.locator("[data-now-row='worker-200']");
    await expect(row).toBeInViewport();
    const [rowBox, footerBox] = await Promise.all([
      boxOf(row),
      boxOf(dialog.getByRole("button", { name: "Continue" })),
    ]);
    expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(footerBox.y);
  });
});

test("Show 49 more under the last bot leaves the other two lists alone", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&set=three-bots`,
  );
  const before = dialog.getByRole("group", { name: "Before" });
  const now = dialog.getByRole("group", { name: "Now" });
  await before.getByRole("button", { name: "179 chats inside" }).click();
  await now.getByRole("button", { name: "60 workers" }).click();
  await now.getByRole("button", { name: "59 workers" }).click();
  const beforeRows = await before
    .locator("[data-old-row]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-old-row")));
  const firstRows = await now
    .locator("[data-now-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-now-row")));
  const targetMore = now.getByRole("button", { name: "Show 49 more" });
  await targetMore.scrollIntoViewIfNeeded();
  await expect(targetMore).toBeInViewport();
  const buttonY = await boxOf(targetMore);
  await targetMore.click();
  const targetRows = now.locator(
    "[data-now-row^='worker-']:not([data-now-row='worker-1']):not([data-now-row='worker-62'])",
  );
  const targetNames = await targetRows.evaluateAll((rows) =>
    rows
      .map((row) => row.getAttribute("data-now-row") ?? "")
      .filter((id) => {
        const number = Number(id.slice(7));
        return number >= 63 && number <= 121;
      }),
  );
  expect(targetNames).toEqual(
    Array.from({ length: 59 }, (_, index) => `worker-${String(index + 63)}`),
  );
  await expect(now.getByRole("button", { name: "Show 48 more" })).toBeVisible();
  await expect(now.getByRole("button", { name: "Show 50 more" })).toBeVisible();
  const afterBeforeRows = await before
    .locator("[data-old-row]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-old-row")));
  expect(afterBeforeRows).toEqual(beforeRows);
  const afterFirstRows = await now
    .locator("[data-now-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-now-row")));
  const otherIds = (ids: readonly (string | null)[]) =>
    ids.filter((id) => {
      const number = Number(id?.slice(7));
      return number < 63 || number > 121;
    });
  expect(otherIds(afterFirstRows)).toEqual(otherIds(firstRows));
  expect(
    Math.abs(
      (await boxOf(now.locator("[data-now-row='worker-73']"))).y - buttonY.y,
    ),
  ).toBeLessThanOrEqual(1);
});

test("showing the second bot leaves Before and the first bot unchanged", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&set=second-bot`,
  );
  const before = dialog.getByRole("group", { name: "Before" });
  const now = dialog.getByRole("group", { name: "Now" });
  await before.getByRole("button", { name: "55 chats inside" }).click();
  await before.getByRole("button", { name: "Show 45 more" }).click();
  await expect(before.locator("[data-old-row^='worker-']")).toHaveCount(55);
  await expect(now.locator("[data-now-row^='worker-']")).toHaveCount(35);
  const beforeRows = await before
    .locator("[data-old-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-old-row")));
  const firstRows = await now
    .locator("[data-now-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-now-row")));
  const secondFold = now.getByRole("button", { name: "20 workers" });
  await expect(secondFold).toHaveAttribute("aria-expanded", "false");
  await secondFold.click();
  await expect(now.locator("[data-now-row^='worker-']")).toHaveCount(45);
  await expect(now.getByRole("button", { name: "Show 10 more" })).toBeVisible();
  expect(
    await before
      .locator("[data-old-row^='worker-']")
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-old-row")),
      ),
  ).toEqual(beforeRows);
  expect(
    await now
      .locator("[data-now-row^='worker-']")
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-now-row")),
      )
      .then((rows) => rows.slice(0, firstRows.length)),
  ).toEqual(firstRows);
});

async function assertWindowSearchKeyboard(
  page: Page,
  mode: "lesson" | "window",
) {
  const url = `${fixture("migration-large-task")}?mode=${mode}&largeBot`;
  const dialog =
    mode === "window"
      ? await openChatsWindow(page, url)
      : await openLesson(page, url);
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await dialog.getByRole("button", { name: "Show 50 more" }).first().click();
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await page.evaluate(() => window.__largeTask.refuse("worker-200"));
  await search.fill("Worker");
  const more = dialog.getByRole("button", { name: "Show 50 more" }).last();
  await more.focus();
  const list = await listOf(dialog);
  const beforeScrollTop = await list.evaluate((element) => element.scrollTop);
  await page.keyboard.press("Enter");
  const worker50 =
    mode === "lesson"
      ? dialog.locator("[data-now-row='worker-50']")
      : chatButton(dialog, "Worker 50");
  const worker51 =
    mode === "lesson"
      ? dialog.locator("[data-now-row='worker-51']")
      : chatButton(dialog, "Worker 51");
  await expect(worker50).toBeFocused();
  let tabs = 0;
  while (
    !(await worker51.evaluate((row) => row === document.activeElement)) &&
    tabs < 3
  ) {
    await page.keyboard.press("Tab");
    tabs += 1;
  }
  await expect(worker51).toBeFocused();
  expect(tabs).toBeLessThanOrEqual(3);
  const afterScrollTop = await list.evaluate((element) => element.scrollTop);
  expect(Math.abs(afterScrollTop - beforeScrollTop)).toBeLessThan(200);
}

test("keyboard search in the lesson reaches Worker 51 with a small scroll", async ({
  page,
}) => {
  await assertWindowSearchKeyboard(page, "lesson");
});

test("keyboard search in the task window reaches Worker 51 with a small scroll", async ({
  page,
}) => {
  await assertWindowSearchKeyboard(page, "window");
});

test("archiving Worker 50 keeps the focused Before row and its place", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&workers=50`,
  );
  const before = dialog.getByRole("group", { name: "Before" });
  const now = dialog.getByRole("group", { name: "Now" });
  const fold = before.getByRole("button", { name: "50 chats inside" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.click();
  await before.getByRole("button", { name: "Show 40 more" }).click();
  const row = before.locator("[data-old-row='worker-45']");
  await row.focus();
  const beforeY = (await boxOf(row)).y;
  for (const archived of [true, false]) {
    await page.evaluate(
      (value) => window.__largeTask.setArchived("worker-50", value),
      archived,
    );
    await expect(before.locator("[data-old-row^='worker-']")).toHaveCount(
      archived ? 49 : 50,
    );
    await expect(now.locator("[data-now-row^='worker-']")).toHaveCount(
      archived ? 49 : 50,
    );
    await expect(row).toBeFocused();
    expect(Math.abs((await boxOf(row)).y - beforeY)).toBeLessThanOrEqual(1);
  }

  const unopened = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&workers=50`,
  );
  const unopenedBefore = unopened.getByRole("group", { name: "Before" });
  let unopenedFold = unopenedBefore.getByRole("button", {
    name: "50 chats inside",
  });
  await expect(unopenedFold).toHaveAttribute("aria-expanded", "false");
  await expect(unopenedBefore.locator("[data-old-row^='worker-']")).toHaveCount(
    0,
  );
  for (const archived of [true, false]) {
    await page.evaluate(
      (value) => window.__largeTask.setArchived("worker-50", value),
      archived,
    );
    unopenedFold = unopenedBefore.getByRole("button", {
      name: archived ? "49 chats inside" : "50 chats inside",
    });
    await expect(unopenedFold).toHaveAttribute("aria-expanded", "false");
    await expect(
      unopenedBefore.locator("[data-old-row^='worker-']"),
    ).toHaveCount(0);
  }

  const openFoldPage = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&workers=50`,
  );
  const openBefore = openFoldPage.getByRole("group", { name: "Before" });
  let openFold = openBefore.getByRole("button", { name: "50 chats inside" });
  await openFold.click();
  await expect(openBefore.locator("[data-old-row^='worker-']")).toHaveCount(10);
  for (const archived of [true, false]) {
    await page.evaluate(
      (value) => window.__largeTask.setArchived("worker-50", value),
      archived,
    );
    openFold = openBefore.getByRole("button", {
      name: archived ? "49 chats inside" : "50 chats inside",
    });
    await expect(openFold).toHaveAttribute("aria-expanded", "true");
    await expect(openBefore.locator("[data-old-row^='worker-']")).toHaveCount(
      10,
    );
  }
});

async function assertKeptRowMenuRefresh(page: Page, mode: "lesson" | "window") {
  const url = `${fixture("migration-large-task")}?mode=${mode}&largeBot`;
  const dialog =
    mode === "window"
      ? await openChatsWindow(page, url)
      : await openLesson(page, url);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const row =
    mode === "lesson"
      ? dialog.getByRole("group", { name: "Now" }).getByRole("button", {
          name: "Worker 200",
          exact: true,
        })
      : chatButton(dialog, "Worker 200");
  await row.click();
  await search.fill("");
  await expect(row).toBeVisible();
  const change = dialog.getByRole("button", { name: "Change to… Worker 200" });
  await change.focus();
  await page.keyboard.press("Enter");
  const listbox = page.getByRole("listbox", { name: "Change to" });
  await expect(listbox).toBeFocused();
  await page.evaluate(() => window.__largeTask.appendWorker());
  await expect(listbox).toBeFocused();
  await page.evaluate(() => window.__largeTask.insertWorkerBefore());
  await expect(listbox).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(change).toBeFocused();
}

test("a kept Worker 200 menu survives appended and inserted rows in the lesson", async ({
  page,
}) => {
  await assertKeptRowMenuRefresh(page, "lesson");
});

test("a kept Worker 200 menu survives appended and inserted rows in the task window", async ({
  page,
}) => {
  await assertKeptRowMenuRefresh(page, "window");
});

test("changing Worker 30 at 60 shown leaves 59 under Bot 0", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await page.evaluate(() => window.__largeTask.openFirst());
  await dialog.getByRole("button", { name: "Show 50 more" }).first().click();
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(60);
  await page.evaluate(() => window.__largeTask.makeBot("worker-30"));
  await expect(dialog.locator("[data-old-row='worker-30']")).toHaveCount(1);
  await expect(dialog.locator("[data-now-row='worker-30']")).toHaveCount(1);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(60);
  await dialog.getByRole("button", { name: "Show 50 more" }).first().click();
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(110);
});

test("mixed threads and workers share each pressed place and pair start", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&set=mixed`,
  );
  const before = dialog.getByRole("group", { name: "Before" });
  await before.getByRole("button", { name: "170 chats inside" }).click();
  const list = await listOf(dialog);
  const moreBefore = before.getByRole("button", { name: "Show 50 more" });
  const moreBeforeBox = await boxOf(moreBefore);
  const listBox = await boxOf(list);
  const toBottom =
    moreBeforeBox.y + moreBeforeBox.height - (listBox.y + listBox.height);
  await list.evaluate((element, delta) => {
    element.scrollTop += delta;
  }, toBottom);
  await nextFrames(page, 2);
  const beforeThread10 = before.locator("[data-old-row='thread-10']");
  const thread10Y = (await boxOf(beforeThread10)).y;
  const nearBottomButton = await boxOf(moreBefore);
  const nearBottomList = await boxOf(list);
  expect(
    Math.abs(
      nearBottomButton.y +
        nearBottomButton.height -
        (nearBottomList.y + nearBottomList.height),
    ),
  ).toBeLessThanOrEqual(1);
  await moreBefore.click();
  await assertMatchingRowsLevel(dialog);
  expect(
    Math.abs((await boxOf(beforeThread10)).y - thread10Y),
  ).toBeLessThanOrEqual(1);
  const thread11Y = (await boxOf(before.locator("[data-old-row='thread-11']")))
    .y;
  const thread10BoxAfter = await boxOf(beforeThread10);
  expect(
    Math.abs(thread11Y - (thread10BoxAfter.y + thread10BoxAfter.height)),
  ).toBeLessThanOrEqual(1);
  const beforeWorkers = await before
    .locator("[data-old-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-old-row")));
  const nowWorkers = await dialog
    .getByRole("group", { name: "Now" })
    .locator("[data-now-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-now-row")));
  expect(beforeWorkers).toEqual(nowWorkers);
  expect(beforeWorkers).toEqual(
    Array.from({ length: 10 }, (_, index) => `worker-${String(index + 1)}`),
  );

  const now = dialog.getByRole("group", { name: "Now" });
  const moreNow = now.getByRole("button", { name: "Show 50 more" });
  await moreNow.scrollIntoViewIfNeeded();
  const nowWorker10 = now.locator("[data-now-row='worker-10']");
  const nowWorker10Y = (await boxOf(nowWorker10)).y;
  const moreNowY = (await boxOf(moreNow)).y;
  await moreNow.click();
  await assertMatchingRowsLevel(dialog);
  expect(
    Math.abs((await boxOf(nowWorker10)).y - nowWorker10Y),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      (await boxOf(now.locator("[data-now-row='worker-11']"))).y - moreNowY,
    ),
  ).toBeLessThanOrEqual(1);
  const allBeforeWorkers = await before
    .locator("[data-old-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-old-row")));
  const allNowWorkers = await now
    .locator("[data-now-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-now-row")));
  expect(allBeforeWorkers).toEqual(allNowWorkers);
  expect(allNowWorkers).toEqual(
    Array.from({ length: 60 }, (_, index) => `worker-${String(index + 1)}`),
  );
});

test("pressing a row under the second bot keeps the other row at the list top", async ({
  page,
}) => {
  // Main does the same with the first bot open. With it closed main keeps both rows in sight, because Before is not folded there.
  for (const firstBotOpen of [false, true]) {
    const dialog = await openLesson(
      page,
      `${fixture("migration-large-task")}?mode=lesson&set=promotion`,
    );
    const now = dialog.getByRole("group", { name: "Now" });
    await now.getByRole("button", { name: "20 workers" }).click();
    await now.getByRole("button", { name: "Show 10 more" }).click();
    if (firstBotOpen) {
      await now.getByRole("button", { name: "109 workers" }).click();
      for (let press = 0; press < 2; press += 1) {
        const more = now.getByRole("button", { name: /^Show \d+ more$/ });
        if ((await more.count()) > 0) await more.first().click();
      }
      await expect(now.locator("[data-now-row^='worker-']")).toHaveCount(110);
    }
    const beforePressed = dialog.locator("[data-old-row='promoted-worker-15']");
    const nowPressed = dialog.locator("[data-now-row='promoted-worker-15']");
    await nowPressed.click();
    await expect(beforePressed).toHaveAttribute("aria-pressed", "true");
    await expect(nowPressed).toHaveAttribute("aria-pressed", "true");
    await expect(nowPressed).not.toBeInViewport();
    const list = await listOf(dialog);
    expect(
      Math.abs((await boxOf(beforePressed)).y - (await boxOf(list)).y),
    ).toBeLessThanOrEqual(1);
  }
});

test.describe("phone presses under a second bot", () => {
  test.use({ hasTouch: true });

  test("a promoted row keeps its screen place and opens its parent bot", async ({
    page,
  }) => {
    const url = `${fixture("migration-large-task")}?mode=lesson&set=promotion`;
    for (const scrollAmount of [0, 40]) {
      const dialog = await openPhoneLesson(page, url);
      await dialog.getByRole("tab", { name: /^Now/ }).click();
      const list = await listOf(dialog);
      if (scrollAmount > 0)
        await list.evaluate((element, amount) => {
          element.scrollTop = amount;
        }, scrollAmount);
      const promotedFold = dialog.getByRole("button", { name: "20 workers" });
      await promotedFold.scrollIntoViewIfNeeded();
      await promotedFold.click();
      if (scrollAmount > 0) {
        await list.evaluate((element, amount) => {
          element.scrollTop = amount;
        }, scrollAmount);
        await nextFrames(page, 2);
      }
      const promoted1 = page.locator("[data-now-row='promoted-worker-1']");
      await promoted1.scrollIntoViewIfNeeded();
      const beforeY = (await boxOf(promoted1)).y;
      const beforeBox = await boxOf(promoted1);
      await page.touchscreen.tap(
        beforeBox.x + beforeBox.width / 2,
        beforeBox.y + beforeBox.height / 2,
      );
      const listbox = page.getByRole("listbox", { name: "Change to" });
      await expect(listbox).toBeVisible();
      expect(
        Math.abs((await boxOf(promoted1)).y - beforeY),
      ).toBeLessThanOrEqual(1);
      await page.keyboard.press("Escape");
      await expect(listbox).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "109 workers" }),
      ).toHaveAttribute("aria-expanded", "true");
      await expect(promoted1).toHaveAttribute("aria-pressed", "true");
      expect(
        Math.abs((await boxOf(promoted1)).y - beforeY),
      ).toBeLessThanOrEqual(1);
    }
  });
});

async function assertWaitPairsMatch(dialog: Locator): Promise<void> {
  const positions = await dialog.evaluate((element) => {
    const oldRows = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row]"),
    ];
    const nowRows = [
      ...element.querySelectorAll<HTMLElement>("[data-now-row]"),
    ];
    return oldRows.map((oldRow) => {
      const id = oldRow.getAttribute("data-old-row");
      const nowRow = nowRows.find(
        (row) => row.getAttribute("data-now-row") === id,
      );
      return {
        id,
        oldY: oldRow.getBoundingClientRect().y,
        nowY: nowRow?.getBoundingClientRect().y ?? null,
      };
    });
  });
  expect(positions.length).toBeGreaterThan(0);
  for (const row of positions) {
    expect(row.nowY, `missing Now row ${row.id}`).not.toBeNull();
    expect(Math.abs(row.oldY - (row.nowY ?? row.oldY))).toBeLessThanOrEqual(1);
  }
}

test("the wait opens and shows both thread lists together on desktop", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=wait&set=threads`,
  );
  const before = dialog.getByRole("group", { name: "Before" });
  const after = dialog.getByRole("group", { name: "After" });
  const oldFold = before.getByRole("button", { name: "60 chats inside" });
  const newFold = after.getByRole("button", { name: "60 chats inside" });
  const [oldFoldBox, newFoldBox] = await Promise.all([
    boxOf(oldFold),
    boxOf(newFold),
  ]);
  expect(Math.abs(oldFoldBox.y - newFoldBox.y)).toBeLessThanOrEqual(1);
  await newFold.click();
  await expect(before.locator("[data-old-row^='thread-']")).toHaveCount(10);
  await expect(after.locator("[data-now-row^='thread-']")).toHaveCount(10);
  await assertWaitPairsMatch(dialog);
  await after.getByRole("button", { name: "Show 50 more" }).click();
  await expect(before.locator("[data-old-row^='thread-']")).toHaveCount(60);
  await expect(after.locator("[data-now-row^='thread-']")).toHaveCount(60);
  await assertWaitPairsMatch(dialog);
});

test.describe("phone wait lists", () => {
  test.use({ hasTouch: true });

  test("After opens threads without visiting Before, which then shows the same 60", async ({
    page,
  }) => {
    const dialog = await openPhoneLesson(
      page,
      `${fixture("migration-large-task")}?mode=wait&set=threads`,
    );
    const after = dialog.getByRole("tabpanel", { name: "After" });
    const fold = after.getByRole("button", { name: "60 chats inside" });
    await fold.click();
    await after.getByRole("button", { name: "Show 50 more" }).click();
    await expect(
      after.getByRole("button", { name: /^Thread \d+$/ }),
    ).toHaveCount(60);
    await dialog.getByRole("tab", { name: /^Before/ }).click();
    await expect(
      dialog
        .getByRole("tabpanel", { name: "Before" })
        .getByRole("button", { name: /^Thread \d+$/ }),
    ).toHaveCount(60);
  });

  test("the wait shows all unknown threads and known workers from After", async ({
    page,
  }) => {
    const dialog = await openPhoneLesson(
      page,
      `${fixture("migration-large-task")}?mode=wait&set=mixed`,
    );
    const after = dialog.getByRole("tabpanel", { name: "After" });
    await after.getByRole("button", { name: "170 chats inside" }).click();
    for (;;) {
      const more = after.getByRole("button", { name: /^Show \d+ more$/ });
      if ((await more.count()) === 0) break;
      await more.first().click();
    }
    await expect(after.locator("[data-now-row^='thread-']")).toHaveCount(60);
    await expect(after.locator("[data-now-row^='worker-']")).toHaveCount(110);
  });
});

test("the Change to menu stays open when a thirteenth worker arrives", async ({
  page,
}) => {
  const dialog = await openChatsWindow(
    page,
    `${fixture("migration-large-task")}?mode=window&workers=12`,
  );
  await dialog.getByRole("button", { name: "12 workers" }).click();
  const row = chatButton(dialog, "Worker 12");
  await row.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const option = page.getByRole("option", { name: "Make bot…" });
  await expect(option).toBeVisible();
  const listbox = page.getByRole("listbox", { name: "Change to" });
  await expect(listbox).toBeFocused();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => window.__largeTask.appendWorker());
  await expect(chatButton(dialog, "Worker 13")).toBeVisible();
  await expect(option).toBeVisible();
  await expect(listbox).toBeFocused();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(makeBotQuestionFor(page, 12)).toBeVisible();
});

test("the Change to menu on worker 55 stays open when a new first worker arrives", async ({
  page,
}) => {
  const dialog = await openChatsWindow(
    page,
    `${fixture("migration-large-task")}?mode=window&largeBot`,
  );
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await dialog.getByRole("button", { name: "Show 50 more" }).click();
  const row = chatButton(dialog, "Worker 55");
  await row.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const option = page.getByRole("option", { name: "Make bot…" });
  await expect(option).toBeVisible();
  const listbox = page.getByRole("listbox", { name: "Change to" });
  await expect(listbox).toBeFocused();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => window.__largeTask.insertWorkerBefore());
  await expect(chatButton(dialog, "Worker 0")).toBeVisible();
  await expect(option).toBeVisible();
  await expect(listbox).toBeFocused();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(makeBotQuestionFor(page, 55)).toBeVisible();
});

test("the task window restores its 60 shown rows after searching", async ({
  page,
}) => {
  const dialog = await openChatsWindow(
    page,
    `${fixture("migration-large-task")}?mode=window&largeBot`,
  );
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await dialog.getByRole("button", { name: "Show 50 more" }).click();
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(1);
  await search.fill("");
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(60);
  const names = await dialog
    .locator("[data-now-row^='worker-']")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-now-row")));
  expect(new Set(names).size).toBe(names.length);
});

test("threads and real task keep pair starts level and visible names in list order", async ({
  page,
}) => {
  for (const set of ["threads", "real"]) {
    const dialog = await openLesson(
      page,
      `${fixture("migration-large-task")}?mode=lesson&set=${set}`,
    );
    await openAllLists(dialog, false);
    for (const fraction of [0, 0.5, 1]) {
      await scrollTo(dialog, fraction);
      await assertMatchingRowsLevel(dialog);
      await assertVisibleRowsOrderedAndUncovered(dialog);
    }
  }
});

test("a refused Worker 200 stays on both sides after search clears", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await page.evaluate(() => window.__largeTask.openFirst());
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  await page.evaluate(() => window.__largeTask.refuse("worker-200"));
  const retry = dialog.getByRole("button", { name: "Try again: Worker 200" });
  await expect(retry).toBeVisible();
  await search.fill("");
  for (const side of ["Before", "Now"] as const) {
    const names = await dialog
      .getByRole("group", { name: side })
      .locator("[data-old-row^='worker-'], [data-now-row^='worker-']")
      .evaluateAll((rows) =>
        rows.map((item) =>
          Number(
            (
              item.getAttribute("data-old-row") ??
              item.getAttribute("data-now-row")
            )?.slice(7),
          ),
        ),
      );
    expect(names.slice(0, 10)).toEqual(
      Array.from({ length: 10 }, (_, index) => index + 1),
    );
    expect(names[10]).toBe(200);
  }
  const nowRow = dialog.locator("[data-now-row='worker-200']");
  await expect(nowRow).toBeInViewport();
  await expect(retry).toBeVisible();
  await expect(dialog.getByText(/Try again/)).toBeVisible();
  const more = dialog.getByRole("button", { name: "Show 50 more" });
  await expect(more.first()).toBeVisible();
  await more.first().focus();
  await page.keyboard.press("Enter");
  await expect(dialog.locator("[data-old-row='worker-10']")).toBeFocused();
  for (let press = 1; press < 4; press += 1) await more.first().click();
  const after = await dialog
    .locator("[data-old-row^='worker-']")
    .evaluateAll((rows) =>
      rows.map((item) => item.getAttribute("data-old-row")),
    );
  expect(after).toEqual(
    Array.from({ length: 211 }, (_, index) => `worker-${String(index + 1)}`),
  );
});

test("a done Worker 200 stays in sight after a full list search clears", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await openAllLists(dialog, false);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  await page.evaluate(() => window.__largeTask.markDone("worker-200"));
  await search.fill("");
  await expect(dialog.locator("[data-now-row='worker-200']")).toBeInViewport();
});

test("opening more workers under a promoted bot opens Before and keeps the press in place", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&set=promotion`,
  );
  const mainNow = dialog.getByRole("group", { name: "Now" }).first();
  await mainNow.getByRole("button", { name: "109 workers" }).click();
  const rows = mainNow.locator(
    "[data-now-row^='worker-']:not([data-now-row='worker-1'])",
  );
  const shownBefore = await rows.count();
  const firstMore = mainNow
    .getByRole("button", { name: "Show 50 more" })
    .first();
  const firstLastY = await boxOf(rows.nth(shownBefore - 1));
  const firstButtonY = await boxOf(firstMore);
  await firstMore.click();
  await expect(rows).toHaveCount(shownBefore + 50);
  expect(
    Math.abs((await boxOf(rows.nth(shownBefore - 1))).y - firstLastY.y),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await boxOf(rows.nth(shownBefore))).y - firstButtonY.y),
  ).toBeLessThanOrEqual(1);

  const secondMore = mainNow
    .getByRole("button", { name: /^Show \d+ more$/ })
    .first();
  await secondMore.scrollIntoViewIfNeeded();
  await expect(secondMore).toBeInViewport();
  const shownAfterFirst = await rows.count();
  const firstSixtyY = await boxOf(rows.nth(shownAfterFirst - 1));
  const secondButtonY = await boxOf(secondMore);
  await secondMore.click();
  expect(
    Math.abs((await boxOf(rows.nth(shownAfterFirst - 1))).y - firstSixtyY.y),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await boxOf(rows.nth(shownAfterFirst))).y - secondButtonY.y),
  ).toBeLessThanOrEqual(1);
});

test("Show 10 more under a second bot leaves Before and the first bot as they are", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&set=promotion`,
  );
  const before = dialog.getByRole("group", { name: "Before" });
  const now = dialog.getByRole("group", { name: "Now" });
  const oldFold = before.getByRole("button", { name: "130 chats inside" });
  const firstBotFold = now.getByRole("button", { name: "109 workers" });
  await expect(oldFold).toHaveAttribute("aria-expanded", "false");
  await expect(firstBotFold).toHaveAttribute("aria-expanded", "false");
  await now.getByRole("button", { name: "20 workers" }).click();
  const rows = now.locator("[data-now-row^='promoted-worker-']");
  await expect(rows).toHaveCount(10);
  const tenth = now.locator("[data-now-row='promoted-worker-10']");
  const more = now.getByRole("button", { name: "Show 10 more" });
  await more.scrollIntoViewIfNeeded();
  await expect(more).toBeInViewport();
  const beforeY = await boxOf(tenth);
  const buttonY = await boxOf(more);
  await more.click();
  await expect(oldFold).toHaveAttribute("aria-expanded", "false");
  await expect(firstBotFold).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(20);
  expect(Math.abs((await boxOf(tenth)).y - beforeY.y)).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await boxOf(rows.nth(10))).y - buttonY.y),
  ).toBeLessThanOrEqual(1);
});

test("the task opens with at most 200 rows, and a press or a search adds at most 50 on each side", async ({
  page,
}) => {
  const dialog = await openLesson(page, FULL_TASK);
  await expect(dialog.getByText("690 chats")).toBeVisible();
  await expect(dialog.getByText("100 bots, 596 workers")).toBeVisible();
  expect(
    await dialog.locator("[data-old-row], [data-now-row]").count(),
  ).toBeLessThanOrEqual(200);
  await expect(dialog.locator("[data-old-row]")).toHaveCount(94);
  await expect(dialog.locator("[data-now-row]")).toHaveCount(100);
  await expect(
    dialog.locator("[data-old-row^='worker-'], [data-now-row^='worker-']"),
  ).toHaveCount(0);
  await dialog
    .getByRole("group", { name: "Before" })
    .getByRole("button", { name: "340 chats inside" })
    .click();
  await expect(dialog.getByText("850 archived").last()).toBeVisible();
  await expect(dialog.locator("[data-old-row], [data-now-row]")).toHaveCount(
    214,
  );
  await expect(
    dialog.locator("[data-old-row^='worker-'], [data-now-row^='worker-']"),
  ).toHaveCount(20);
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(10);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(10);
  await dialog.getByRole("button", { name: "Show 50 more" }).first().click();
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(60);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(60);
  await dialog.getByRole("searchbox", { name: "Find a chat" }).fill("Worker");
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(50);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(50);
});

test("each real Show 50 more press adds 50 workers in order and leaves the old view steady", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.onlyLargeBot());
  await dialog.getByRole("button", { name: "340 workers" }).click();
  const list = await listOf(dialog);
  for (let shown = 10; shown < 340; shown += 50) {
    const previous = dialog.locator(`[data-old-row='worker-${String(shown)}']`);
    await previous.focus();
    const before = await list.evaluate((element) => element.scrollTop);
    const more = dialog
      .getByRole("button", { name: /^Show \d+ more$/ })
      .first();
    const expected = Math.min(shown + 50, 340);
    await more.click();
    const state = await list.evaluate((element) => {
      const oldOrder = [
        ...element.querySelectorAll("[data-old-row^='worker-']"),
      ].map((row) => row.getAttribute("data-old-row"));
      const nowOrder = [
        ...element.querySelectorAll("[data-now-row^='worker-']"),
      ].map((row) => row.getAttribute("data-now-row"));
      const showMore = [...element.querySelectorAll("button")]
        .map((button) => button.textContent.trim())
        .filter((name) => /^Show \d+ more$/.test(name));
      return {
        oldOrder,
        nowOrder,
        showMore,
        focusedOld: document.activeElement?.getAttribute("data-old-row"),
        scrollTop: element.scrollTop,
      };
    });
    expect(state.focusedOld).toBe(`worker-${String(shown)}`);
    expect(state.scrollTop).toBe(before);
    const oldOrder = state.oldOrder;
    expect(oldOrder).toEqual(
      Array.from(
        { length: expected },
        (_, index) => `worker-${String(index + 1)}`,
      ),
    );
    expect(state.nowOrder).toEqual(oldOrder);
    if (expected < 340) {
      expect(state.showMore).toEqual([
        `Show ${String(Math.min(340 - expected, 50))} more`,
        `Show ${String(Math.min(340 - expected, 50))} more`,
      ]);
    } else {
      expect(state.showMore).toHaveLength(0);
    }
  }
});

test("the 340 workers stay readable at the top, middle, and end", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.onlyLargeBot());
  await openAllLargeWorkers(dialog);
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(dialog, fraction);
    await assertVisibleRowsOrderedAndUncovered(dialog);
    await assertNowHalfHasNoBareGaps(dialog, "Now");
    await assertMatchingRowsLevel(dialog);
  }
});

test("an unsearched Worker 200 names its place in each long list", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  await scrollTo(dialog, 0.5);
  const rows = chatButton(dialog, "Worker 200");
  await expect(rows).toHaveCount(2);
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
  const matches = chatButton(dialog, "Worker 200");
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

async function openWaitBefore(page: Page, width: number): Promise<Locator> {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=wait&largeBot`,
  );
  await page.setViewportSize({ width, height: width <= 600 ? 844 : 900 });
  await nextFrames(page, 2);
  await expect(
    dialog.getByRole("heading", { name: "Migrating your task" }),
  ).toBeVisible();
  if (width <= 600) {
    await dialog.getByRole("tab", { name: /^Before/ }).click();
    await expect(dialog.getByRole("tab", { name: /^Before/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }
  const beforeFold = dialog
    .getByRole("button", { name: "340 chats inside" })
    .first();
  if ((await beforeFold.getAttribute("aria-expanded")) === "false") {
    await beforeFold.focus();
    await page.keyboard.press("Enter");
  }
  await expect(beforeFold).toHaveAttribute("aria-expanded", "true");
  const more = dialog.getByRole("button", { name: "Show 50 more" }).first();
  await expect(more).toBeVisible();
  for (let press = 0; press < 3; press += 1) await more.click();
  return dialog;
}

async function assertLitWaitRowKeepsItsPlace(
  page: Page,
  width: number,
): Promise<void> {
  const dialog = await openWaitBefore(page, width);
  await scrollTo(dialog, 0.5);
  const beforeRow = dialog.locator("[data-old-row='worker-100']");
  await beforeRow.click();
  if (width <= 600)
    await expect(dialog.getByRole("tab", { name: /^After/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  const afterRow = dialog.locator("[data-now-row='worker-100']");
  await expect(afterRow).toHaveAttribute("aria-pressed", "true");
  if (width > 600) {
    const beforeWorkerY = await boxOf(beforeRow);
    const waitingNowWorkerY = await boxOf(afterRow);
    expect(Math.abs(beforeWorkerY.y - waitingNowWorkerY.y)).toBeLessThanOrEqual(
      1,
    );
  }
  const list = await listOf(dialog);
  const beforeScrollTop = await list.evaluate((element) => element.scrollTop);
  const before = await firstVisibleRow(list, "now");
  expect(beforeScrollTop).toBeGreaterThan(0);
  await page.evaluate(() => window.__largeTask.turnIntoLesson());
  if (width <= 600)
    await expect(dialog.getByRole("tab", { name: /^Now/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(160);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(160);
  await expect(afterRow).toHaveAttribute("aria-pressed", "true");
  await expect(afterRow).toBeInViewport();
  if (width > 600) {
    const lessonBeforeWorkerY = await boxOf(
      dialog.locator("[data-old-row='worker-100']"),
    );
    const lessonNowWorkerY = await boxOf(afterRow);
    expect(
      Math.abs(lessonBeforeWorkerY.y - lessonNowWorkerY.y),
    ).toBeLessThanOrEqual(1);
  }
  const afterList = await listOf(dialog);
  const after = await firstVisibleRow(afterList, "now");
  if (width > 600) {
    const afterScrollTop = await afterList.evaluate(
      (element) => element.scrollTop,
    );
    expect(Math.abs(afterScrollTop - beforeScrollTop)).toBeLessThanOrEqual(1);
    expect(after.id).toBe(before.id);
    expect(after.offsetTop).toBe(before.offsetTop);
  } else {
    expect(after.id).toBe(before.id);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
  }
}

test("a lit desktop wait row keeps its paired row and scroll place in the lesson", async ({
  page,
}) => {
  await assertLitWaitRowKeepsItsPlace(page, 1280);
});

test("a lit phone row moves from Before to After, then Now, with its scroll place", async ({
  page,
}) => {
  await assertLitWaitRowKeepsItsPlace(page, 390);
});

test("a phone without a lit row stays on Before through the lesson", async ({
  page,
}) => {
  const dialog = await openWaitBefore(page, 390);
  const list = await listOf(dialog);
  await scrollTo(dialog, 0.5);
  const beforeScrollTop = await list.evaluate((element) => element.scrollTop);
  const before = await firstVisibleRow(list, "old");
  expect(beforeScrollTop).toBeGreaterThan(0);
  await page.evaluate(() => window.__largeTask.turnIntoLesson());
  await expect(dialog.getByRole("tab", { name: /^Before/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(160);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(160);
  const after = await firstVisibleRow(await listOf(dialog), "old");
  expect(after.id).toBe(before.id);
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
});

test("refusing worker 30 opens its folded bot and leaves Try again visible", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await page.evaluate(() => window.__largeTask.refuse("worker-30"));
  const row = dialog.locator("[data-now-row='worker-30']");
  await expect(row).toBeVisible();
  await expect(row).toBeInViewport();
  await expect(
    dialog.getByRole("button", { name: "Try again: Worker 30" }),
  ).toBeVisible();
  const fold = dialog.getByRole("button", { name: "340 workers" });
  await expect(fold).toHaveAttribute("aria-expanded", "true");
});

test("an open Before list at 50 chats stays open when the fifty-first arrives", async ({
  page,
}) => {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=lesson&set=50`,
  );
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(49);
  await page.evaluate(() => window.__largeTask.appendWorker());
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(50);
  await expect(
    dialog.getByRole("button", { name: "51 chats inside" }),
  ).toHaveCount(0);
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
  const row = chatButton(dialog, "Worker 340").nth(1);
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
  const focused = dialog.locator("[data-old-row='worker-200']");
  await focused.scrollIntoViewIfNeeded();
  await expect(focused).toBeInViewport();
  await focused.focus();
  const before = await boxOf(focused);

  await page.evaluate(() => window.__largeTask.removeFirstWorkers(100));

  await expect(focused).toBeInViewport();
  await expect(focused).toBeFocused();
  expect(Math.abs((await boxOf(focused)).y - before.y)).toBeLessThanOrEqual(2);
});

test("the first visible phone row keeps its place and focus after earlier workers go", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  await page.setViewportSize({ width: 390, height: 844 });
  await nextFrames(page, 1);
  await dialog.getByRole("tab", { name: /^Now/ }).click();
  const visible = dialog.locator("[data-now-row='worker-200']");
  await visible.scrollIntoViewIfNeeded();
  await expect(visible).toBeInViewport();
  await visible.focus();
  const before = await boxOf(visible);
  await page.evaluate(() => window.__largeTask.removeFirstWorkers(100));
  await expect(visible).toBeInViewport();
  await expect(visible).toBeFocused();
  expect(Math.abs((await boxOf(visible)).y - before.y)).toBeLessThanOrEqual(2);
});

test("Tab crosses the boundary between Before and Now in both directions", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const lastBefore = dialog.locator("[data-old-row='worker-340']");
  const firstNow = dialog.locator("[data-now-row='bot-0']");
  await lastBefore.focus();
  await page.keyboard.press("Tab");
  await expect(firstNow).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(lastBefore).toBeFocused();
  const worker338 = dialog.locator("[data-old-row='worker-338']");
  await worker338.evaluate((element) => {
    if (!(element instanceof HTMLElement))
      throw new Error("Worker row is not an HTMLElement");
    element.focus({ preventScroll: true });
  });
  await page.keyboard.press("Tab");
  await expect(dialog.locator("[data-old-row='worker-339']")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(lastBefore).toBeFocused();
});

test("ten updates keep the first visible row in a long search", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.nameMany(300));
  await openAllLargeWorkers(dialog);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Bulk worker");
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(50);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(50);
  for (let pageNumber = 0; pageNumber < 2; pageNumber += 1) {
    await dialog.getByRole("button", { name: "Show 50 more" }).click();
  }
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(150);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(150);
  await scrollTo(dialog, 0.75);
  const list = await listOf(dialog);
  const firstVisible = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const row = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row^='worker-']"),
    ].find((candidate) => {
      const box = candidate.getBoundingClientRect();
      return box.bottom > bounds.top && box.top < bounds.bottom;
    });
    return row === undefined
      ? null
      : { id: row.dataset.oldRow, y: row.getBoundingClientRect().y };
  });
  if (firstVisible === null || firstVisible.id === undefined)
    throw new Error("No matching row is in view");
  for (let number = 1; number <= 10; number += 1) {
    await page.evaluate((index) => {
      window.__largeTask.updateTitle(
        `worker-${String(index)}`,
        `Bulk worker ${String(index)} revision`,
      );
    }, number);
  }
  await expect(search).toHaveValue("Bulk worker");
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(150);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(150);
  const current = list.locator(`[data-old-row='${firstVisible.id}']`);
  await expect(current).toBeInViewport();
  expect(
    Math.abs((await boxOf(current)).y - firstVisible.y),
  ).toBeLessThanOrEqual(2);
});

test("fifty updates keep the large list in place without a search", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  const matches = chatButton(dialog, "Worker 200");
  await matches.last().scrollIntoViewIfNeeded();
  await expect(matches.first()).toBeInViewport();
  await expect(matches.last()).toBeInViewport();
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
  const current = chatButton(dialog, "Worker 200 revision 25").last();
  await expect(current).toBeInViewport();
  expect(Math.abs((await boxOf(current)).y - before.y)).toBeLessThanOrEqual(2);
  expect(
    Math.abs((await list.evaluate((element) => element.scrollTop)) - scrollTop),
  ).toBeLessThanOrEqual(1);
  await assertVisibleRowsOrderedAndUncovered(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
});

test("folding a group above the window keeps lower pairs level", async ({
  page,
}) => {
  const dialog = await openLesson(page, FULL_TASK);
  await page.evaluate(() => window.__largeTask.openFirst());
  const group = dialog.getByRole("button", { name: "340 workers" }).first();
  const pair = chatButton(dialog, "Bot 30");
  await expect(pair).toHaveCount(2);
  await pair.first().evaluate((element) => {
    if (!(element instanceof HTMLElement))
      throw new Error("Bot row is not an HTMLElement");
    element.scrollIntoView({ block: "center" });
  });
  await nextFrames(page, 2);
  await expect(pair.first()).toBeInViewport();
  await expect(pair.last()).toBeInViewport();
  const list = await listOf(dialog);
  const visibleFirstGroupRows = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return [
      ...element.querySelectorAll<HTMLElement>("[data-now-row^='worker-']"),
    ].filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom;
    }).length;
  });
  expect(visibleFirstGroupRows).toBe(0);
  const before = await Promise.all([pair.first(), pair.last()].map(boxOf));
  await group.evaluate((element) => {
    if (!(element instanceof HTMLElement))
      throw new Error("Group row is not an HTMLElement");
    element.focus({ preventScroll: true });
  });
  await page.keyboard.press("Enter");
  await expect(pair.first()).toBeInViewport();
  await expect(pair.last()).toBeInViewport();
  const after = await Promise.all([pair.first(), pair.last()].map(boxOf));
  expect(Math.abs(after[0].y - before[0].y)).toBeLessThanOrEqual(1);
  expect(Math.abs(after[1].y - before[1].y)).toBeLessThanOrEqual(1);
  await assertMatchingRowsLevel(dialog);
});

test("archiving and restoring a worker updates its open group and accessible place", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await page.evaluate(() => window.__largeTask.archiveParentTask());
  await page.evaluate(() => window.__largeTask.openFirst());
  await expect(dialog.getByText("1 bot, 340 workers")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "340 workers" }),
  ).toBeVisible();

  await page.evaluate(() => window.__largeTask.setArchived("worker-6", true));
  await expect(dialog.getByText("1 bot, 339 workers")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "339 workers" }),
  ).toBeVisible();
  const archivedDescription = await dialog
    .locator("[data-now-row='worker-6']")
    .getAttribute("aria-describedby");
  expect(archivedDescription).not.toBeNull();
  await expect(dialog.locator(`#${archivedDescription}`)).toHaveText(
    "a worker for Bot 0",
  );

  await page.evaluate(() => window.__largeTask.setArchived("worker-6", false));
  await expect(dialog.getByText("1 bot, 340 workers")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "340 workers" }),
  ).toBeVisible();
  const activeDescription = await dialog
    .locator("[data-now-row='worker-6']")
    .getAttribute("aria-describedby");
  expect(activeDescription).not.toBeNull();
  await expect(dialog.locator(`#${activeDescription}`)).toContainText(
    "row 6 of 340",
  );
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
  await assertVisibleRowsOrderedAndUncovered(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
  await assertRefusalPairStartsLevel(dialog);
  await assertMatchingRowsLevel(dialog);
});

test("large letters keep the long rows filled and the matching pair level", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  await page.addStyleTag({ content: "html { font-size: 24px; }" });
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(dialog, fraction);
    await assertVisibleRowsOrderedAndUncovered(dialog);
  }
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const rows = chatButton(dialog, "Worker 200");
  await expect(rows).toHaveCount(2);
  const boxes = await Promise.all([rows.nth(0), rows.nth(1)].map(boxOf));
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
});

test("a search with 300 matches draws at most 50 on each side", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.nameMany(300));
  await openAllLargeWorkers(dialog);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Bulk worker");
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(50);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(50);
  await expect(
    dialog.locator("[data-old-row='bot-0'], [data-now-row='bot-0']"),
  ).toHaveCount(2);
  await expect(
    dialog.getByRole("button", { name: "Show 50 more" }),
  ).toHaveCount(1);
  await dialog.getByRole("button", { name: "Show 50 more" }).first().click();
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(100);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(100);
});

test("done and refused rows stay visible in the open list", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.onlyLargeBot());
  await page.evaluate(() => window.__largeTask.openFirst());
  await page.evaluate(() => {
    window.__largeTask.markDone("worker-200");
    window.__largeTask.refuse("worker-250");
  });
  for (const side of ["old", "now"] as const) {
    const names = await dialog
      .locator(`[data-${side}-row^='worker-']`)
      .evaluateAll(
        (rows, rowSide) =>
          rows.map((row) => row.getAttribute(`data-${rowSide}-row`)),
        side,
      );
    expect(names).toEqual([
      ...Array.from(
        { length: 10 },
        (_, index) => `worker-${String(index + 1)}`,
      ),
      "worker-200",
      "worker-250",
    ]);
  }
  await expect(
    dialog.getByRole("button", { name: "Show 50 more" }),
  ).toHaveCount(2);
});

test("200 changes from the change store stay reachable while scrolling", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await page.evaluate(() => window.__largeTask.markManyChanging(200));
  await page.evaluate(() => window.__largeTask.openFirst());
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(200);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(200);
  await expect(dialog.locator("[data-old-row='worker-200']")).toBeAttached();
  await expect(dialog.locator("[data-now-row='worker-200']")).toBeAttached();
  await expect(
    dialog.getByRole("button", { name: "Show 50 more" }),
  ).toHaveCount(2);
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

/** With "Now" shown, or "After" in the wait. */
async function openAllOnPhone(
  page: Page,
  mode: "lesson" | "wait",
): Promise<Locator> {
  const dialog = await openLesson(
    page,
    `${fixture("migration-large-task")}?mode=${mode}&largeBot`,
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

  for (const scenario of [
    {
      title: "Before keeps its scroll place while Now is open, with long lists",
      firstTab: "Before",
      firstFraction: 0.8,
      otherTab: "Now",
      otherFraction: 0.65,
    },
    {
      title: "Now keeps its scroll place while Before is open, with long lists",
      firstTab: "Now",
      firstFraction: 0.65,
      otherTab: "Before",
      otherFraction: 0.8,
    },
  ] as const) {
    test(scenario.title, async ({ page }) => {
      const dialog = await openLesson(page, undefined);
      await page.setViewportSize({ width: 390, height: 844 });
      await nextFrames(page, 2);
      const before = dialog.getByRole("tab", { name: /^Before/ });
      const now = dialog.getByRole("tab", { name: /^Now/ });
      const tab = (name: "Before" | "Now") =>
        name === "Before" ? before : now;
      const tap = async (target: Locator): Promise<void> => {
        const box = await boxOf(target);
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
      };

      await tap(now);
      await dialog.getByRole("button", { name: "340 workers" }).click();
      for (;;) {
        const more = dialog.getByRole("button", { name: /^Show \d+ more$/ });
        if ((await more.count()) === 0) break;
        await more.first().click();
      }
      await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(
        340,
      );
      await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(
        340,
      );

      await tap(tab(scenario.firstTab));
      await scrollTo(dialog, scenario.firstFraction);
      const firstPlace = await (
        await listOf(dialog)
      ).evaluate((element) => element.scrollTop);
      await tap(tab(scenario.otherTab));
      await scrollTo(dialog, scenario.otherFraction);
      const otherPlace = await (
        await listOf(dialog)
      ).evaluate((element) => element.scrollTop);
      expect(firstPlace).toBeGreaterThan(0);
      expect(otherPlace).toBeGreaterThan(0);
      expect(firstPlace).not.toBe(otherPlace);

      await tap(tab(scenario.firstTab));
      await expect
        .poll(async () =>
          (await listOf(dialog)).evaluate((element) => element.scrollTop),
        )
        .toBe(firstPlace);
    });
  }

  test("a scrolled-into-view row opens its phone menu and Cancel returns focus", async ({
    page,
  }) => {
    const dialog = await openAllOnPhone(page, "lesson");
    await waitForRoleChangeSupport(page);
    await dialog.getByRole("button", { name: "340 workers" }).click();
    await dialog.getByRole("button", { name: "Show 50 more" }).click();
    const row = dialog.locator("[data-now-row='worker-55']");
    await expect(row).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    await row.click();
    await page.getByRole("option", { name: "Make bot…" }).click();
    const question = makeBotQuestionFor(page, 55);
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toBeFocused();
  });
});
