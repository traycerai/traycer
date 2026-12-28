import type { LargeTaskControl } from "../src/__tests__/browser/migration-large-task-globals";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const TASK = fixture("migration-large-task") + "?mode=lesson&largeBot";
const FULL_TASK = fixture("migration-large-task") + "?mode=lesson";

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
    return ["Before", "Now"].flatMap((side) => {
      const group = element.querySelector<HTMLElement>(
        `[role="group"][aria-label="${side}"]`,
      );
      if (group === null) return [false, false, false];
      const reachable = [
        ...group.querySelectorAll<HTMLButtonElement>(
          "button[aria-pressed], button[aria-expanded]",
        ),
      ].filter((row) => {
        const box = row.getBoundingClientRect();
        if (
          box.top < 0 ||
          box.bottom > window.innerHeight ||
          box.left < 0 ||
          box.right > window.innerWidth
        )
          return false;
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return hit !== null && row.contains(hit);
      });
      const samples = [
        reachable[0],
        reachable[Math.floor(reachable.length / 2)],
        reachable.at(-1),
      ];
      return samples.map((row) => row !== undefined);
    });
  });
  expect(hits).toEqual([true, true, true, true, true, true]);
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
  const before = workerRow(dialog, "Worker 20").first();
  const now = workerRow(dialog, "Worker 20").nth(1);
  const [beforeBounds, nowBounds] = await Promise.all([
    boxOf(before),
    boxOf(now),
  ]);
  expect(Math.abs(beforeBounds.y - nowBounds.y)).toBeLessThanOrEqual(1);
  const refusal = dialog.getByRole("status").filter({ hasText: /offline/ });
  await expect(refusal).toBeVisible();
  const refusalBounds = await boxOf(refusal);
  const nextNow = workerRow(dialog, "Worker 21").nth(1);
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

async function openAllLargeWorkers(dialog: Locator): Promise<void> {
  await dialog
    .page()
    .evaluate(() =>
      (
        window as Window & { readonly __largeTask: LargeTaskControl }
      ).__largeTask.onlyLargeBot(),
    );
  await dialog
    .page()
    .evaluate(() =>
      (
        window as Window & { readonly __largeTask: LargeTaskControl }
      ).__largeTask.openAll(),
    );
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
    .poll(() =>
      page.evaluate(() =>
        (
          window as Window & { readonly __largeTask: LargeTaskControl }
        ).__largeTask.roleRequests(),
      ),
    )
    .toContainEqual({ method: "supported", chatIds: [] });
}

test("opening the task and one Show 50 more press draw at most 50 new rows per side", async ({
  page,
}) => {
  const dialog = await openLesson(page, FULL_TASK);
  await expect(dialog.getByText("690 chats")).toBeVisible();
  await expect(dialog.getByText("100 bots, 596 workers")).toBeVisible();
  await dialog.getByRole("button", { name: "340 chats inside" }).click();
  await expect(dialog.getByText("850 archived").last()).toBeVisible();
  const more = dialog.getByRole("button", { name: "Show 50 more" }).first();
  await expect(more).toBeVisible();
  const beforeOld = await dialog.locator("[data-old-row^='worker-']").count();
  const beforeNow = await dialog.locator("[data-now-row^='worker-']").count();
  await more.click();
  const afterOld = await dialog.locator("[data-old-row^='worker-']").count();
  const afterNow = await dialog.locator("[data-now-row^='worker-']").count();
  expect(afterOld - beforeOld).toBeLessThanOrEqual(50);
  expect(afterNow - beforeNow).toBeLessThanOrEqual(50);
  await expect(
    dialog.locator("[data-old-row='worker-60'], [data-now-row='worker-60']"),
  ).toHaveCount(2);
  await dialog.getByRole("searchbox", { name: "Find a chat" }).fill("Worker");
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(50);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(50);
});

test("each real Show 50 more press adds 50 workers in order and leaves the old view steady", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.onlyLargeBot(),
  );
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
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.onlyLargeBot(),
  );
  await openAllLargeWorkers(dialog);
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(dialog, fraction);
    await assertRowsAtThreePoints(dialog);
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
  const rows = workerRow(dialog, "Worker 200");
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
    .poll(() =>
      page.evaluate(() =>
        (
          window as Window & { readonly __largeTask: LargeTaskControl }
        ).__largeTask.roleRequests(),
      ),
    )
    .toContainEqual({ method: "change", chatIds: ["worker-200"] });
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.makeBot("worker-200"),
  );
  await expect(matches).toHaveCount(2);
  await expect(matches.nth(0)).toBeInViewport();
  await expect(matches.nth(1)).toBeInViewport();
  await expect(matches.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(matches.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(matches.nth(1)).toHaveAccessibleDescription(/a bot/);
  await assertChangedWorkerPairLevel(dialog);

  await page.evaluate(() => {
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.updateTitle("worker-201", "Worker 201 revision");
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

test("a refused Worker 200 stays in sight after its search is cleared", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.onlyLargeBot(),
  );
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.refuse("worker-200"),
  );
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  await expect(
    dialog.getByRole("button", { name: "Try again: Worker 200" }),
  ).toBeVisible();
  await search.fill("");
  await expect(search).toHaveValue("");
  await expect(dialog.locator("[data-old-row='worker-200']")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Try again: Worker 200" }),
  ).toBeVisible();
  const more = dialog.getByRole("button", { name: "Show 50 more" }).first();
  await expect(more).toBeVisible();
  for (let press = 0; press < 4; press += 1) await more.click();
  const names = await dialog.evaluate(() => {
    return [
      ...document.querySelectorAll<HTMLElement>("[data-old-row^='worker-']"),
    ].map((row) => row.getAttribute("data-old-row"));
  });
  expect(names.slice(198, 201)).toEqual([
    "worker-199",
    "worker-200",
    "worker-201",
  ]);
  expect(names.filter((name) => name === "worker-200")).toHaveLength(1);
  await expect(
    dialog.getByRole("button", { name: "Try again: Worker 200" }),
  ).toBeVisible();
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
    .poll(() =>
      page.evaluate(() =>
        (
          window as Window & { readonly __largeTask: LargeTaskControl }
        ).__largeTask.roleRequests(),
      ),
    )
    .toContainEqual({ method: "change", chatIds: ["worker-200"] });
});

test("pulling Worker 340 keeps going while the list scrolls away from it", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.onlyLargeBot(),
  );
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
    .poll(() =>
      page.evaluate(() =>
        (
          window as Window & { readonly __largeTask: LargeTaskControl }
        ).__largeTask.roleRequests(),
      ),
    )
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

  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.removeFirstWorkers(100),
  );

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
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.removeFirstWorkers(100),
  );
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
});

test("ten updates keep the first visible row in a long search", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.nameMany(300),
  );
  await openAllLargeWorkers(dialog);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Bulk worker");
  for (let pageNumber = 0; pageNumber < 2; pageNumber += 1) {
    await dialog.getByRole("button", { name: "Show 50 more" }).click();
  }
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
      (
        window as Window & { readonly __largeTask: LargeTaskControl }
      ).__largeTask.updateTitle(
        `worker-${String(index)}`,
        `Bulk worker ${String(index)} revision`,
      );
    }, number);
  }
  await expect(search).toHaveValue("Bulk worker");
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
  const matches = workerRow(dialog, "Worker 200");
  await matches.last().scrollIntoViewIfNeeded();
  await expect(matches.first()).toBeInViewport();
  await expect(matches.last()).toBeInViewport();
  const list = await listOf(dialog);
  const onScreen = matches.last();
  const before = await boxOf(onScreen);
  const scrollTop = await list.evaluate((element) => element.scrollTop);
  for (let update = 1; update <= 25; update += 1) {
    await page.evaluate((version) => {
      (
        window as Window & { readonly __largeTask: LargeTaskControl }
      ).__largeTask.updateTitle(
        "worker-339",
        `Worker 339 far revision ${String(version)}`,
      );
    }, update);
  }
  for (let update = 1; update <= 25; update += 1) {
    await page.evaluate((version) => {
      (
        window as Window & { readonly __largeTask: LargeTaskControl }
      ).__largeTask.updateTitle(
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
  await assertRowsAtThreePoints(dialog);
  await assertNowHalfHasNoBareGaps(dialog, "Now");
});

test("folding a group above the window keeps lower pairs level", async ({
  page,
}) => {
  const dialog = await openLesson(page, FULL_TASK);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.openAll(),
  );
  const group = dialog.getByRole("button", { name: "340 workers" }).first();
  await scrollTo(dialog, 0.65);
  await group.dispatchEvent("click");
  await scrollTo(dialog, 0.65);
  await expect(chatButton(dialog, "Bot 1")).toHaveCount(2);
  await assertMatchingRowsLevel(dialog);
});

test("archiving and restoring a worker updates its open group and accessible place", async ({
  page,
}) => {
  const dialog = await openLesson(page, TASK);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.archiveParentTask(),
  );
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.openFirst(),
  );
  await expect(dialog.getByText("1 bot, 340 workers")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "340 workers" }),
  ).toBeVisible();

  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.setArchived("worker-6", true),
  );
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

  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.setArchived("worker-6", false),
  );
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
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.refuseLong("worker-20"),
  );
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
  await assertRowsAtThreePoints(dialog);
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
    await assertRowsAtThreePoints(dialog);
  }
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const rows = chatButton(dialog, "Worker 200");
  await expect(rows).toHaveCount(2);
  const boxes = await Promise.all([rows.nth(0), rows.nth(1)].map(boxOf));
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
});

test("a wait turns into the lesson with its open workers in place", async ({
  page,
}) => {
  const waitUrl = fixture("migration-large-task") + "?mode=wait&largeBot";
  const dialog = await openLesson(page, waitUrl);
  await expect(
    dialog.getByRole("heading", { name: "Migrating your task" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.openAll(),
  );
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.turnIntoLesson(),
  );
  await expect(
    dialog.getByRole("heading", { name: "What changed in this task" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "340 workers" }),
  ).toBeVisible();
  await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(340);
  await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(340);
  const lit = dialog.locator("[data-now-row='worker-200']");
  await lit.click();
  await expect(lit).toHaveAttribute("aria-pressed", "true");
  await scrollTo(dialog, 0.5);
  await assertRowsAtThreePoints(dialog);
});

test("a search with 300 matches draws at most 50 on each side", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.nameMany(300),
  );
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
  await openAllLargeWorkers(dialog);
  await page.evaluate(() => {
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.markDone("worker-200");
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.refuse("worker-250");
  });
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(2);
  await expect(chatButton(dialog, "Worker 250")).toHaveCount(2);
});

test("200 changes from the change store stay reachable while scrolling", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await openAllLargeWorkers(dialog);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.markManyChanging(200),
  );
  const list = await listOf(dialog);
  const reached = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const numbers = new Set<number>();
    const rows = [
      ...element.querySelectorAll<HTMLElement>("[data-old-row^='worker-']"),
    ];
    for (let step = 0; step <= 40; step += 1) {
      element.scrollTop =
        ((element.scrollHeight - element.clientHeight) * step) / 40;
      for (const row of rows) {
        const box = row.getBoundingClientRect();
        const number = Number(row.dataset.oldRow?.slice(7));
        if (number <= 200 && box.bottom > bounds.top && box.top < bounds.bottom)
          numbers.add(number);
      }
    }
    return numbers.size;
  });
  expect(reached).toBe(200);
  await expect(
    dialog.getByRole("button", { name: /^Show \\d+ more$/ }),
  ).toHaveCount(0);
});

test("removing a chat while it matches a search removes it from both sides", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  await expect(chatButton(dialog, "Worker 200")).toHaveCount(2);
  await page.evaluate(() =>
    (
      window as Window & { readonly __largeTask: LargeTaskControl }
    ).__largeTask.takeAway("worker-200"),
  );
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

  test("both tabs keep their scroll place with long lists", async ({
    page,
  }) => {
    const dialog = await openLesson(page, undefined);
    await openAllLargeWorkers(dialog);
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
    await expect(dialog.locator("[data-old-row^='worker-']")).toHaveCount(340);
    const beforePlace = await (
      await listOf(dialog)
    ).evaluate((element) => element.scrollTop);
    await tap(now);
    await scrollTo(dialog, 0.65);
    await expect(dialog.locator("[data-now-row^='worker-']")).toHaveCount(340);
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

  test("a scrolled-into-view row opens its phone menu and Cancel returns focus", async ({
    page,
  }) => {
    const dialog = await openAllOnPhone(page, "lesson");
    await waitForRoleChangeSupport(page);
    const row = dialog.locator("[data-now-row='worker-200']");
    await expect(row).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    await row.click();
    await page.getByRole("option", { name: "Make bot…" }).click();
    const question = makeBotQuestion(page);
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toBeFocused();
  });
});
