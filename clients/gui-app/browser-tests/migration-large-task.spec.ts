import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const TASK = fixture("migration-large-task") + "?mode=lesson";
const WAIT = fixture("migration-large-task") + "?mode=wait";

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

function listOf(dialog: Locator): Locator {
  return dialog.locator("div.overflow-y-auto").last();
}

async function rowCount(dialog: Locator): Promise<number> {
  return listOf(dialog).locator("button[aria-pressed]").count();
}

async function scrollTo(dialog: Locator, fraction: number): Promise<void> {
  await listOf(dialog).evaluate((element, ratio) => {
    element.scrollTop = (element.scrollHeight - element.clientHeight) * ratio;
  }, fraction);
  await nextFrames(dialog.page(), 2);
}

async function assertRowsAtThreePoints(dialog: Locator): Promise<void> {
  const box = await boxOf(listOf(dialog));
  const hits = await dialog.evaluate((element, bounds) => {
    const result: Array<{ side: string; name: string | null; empty: boolean }> =
      [];
    for (const [side, px] of [
      ["before", bounds.x + bounds.width * 0.25],
      ["now", bounds.x + bounds.width * 0.75],
    ] as const) {
      for (const py of [
        bounds.y + 8,
        bounds.y + bounds.height / 2,
        bounds.y + bounds.height - 8,
      ]) {
        const hit = document.elementFromPoint(px, py);
        const row = hit?.closest<HTMLButtonElement>("button[aria-pressed]");
        result.push({
          side,
          name: row?.textContent.trim() ?? null,
          empty: hit?.closest("[data-rows-out-of-sight]") !== null,
        });
      }
    }
    void element;
    return result;
  }, box);
  expect(hits).toHaveLength(6);
  expect(hits.every(({ name, empty }) => name !== null && !empty)).toBe(true);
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

test("the open 340-worker group draws readable rows at the top, middle and end under the 120-row limit", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await expect(dialog.getByText("690 chats")).toBeVisible();
  await expect(dialog.getByText("100 bots, 596 workers")).toBeVisible();
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await expect(dialog.getByText("850 archived")).toBeVisible();
  await dialog.getByRole("button", { name: "Show 330 more" }).first().click();
  await nextFrames(page, 2);
  for (const fraction of [0, 0.5, 1, 0.5, 0]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await assertMatchingRowsLevel(dialog);
  }
  await expect(dialog.getByRole("button", { name: "Worker 1" })).toHaveCount(2);
  await scrollTo(dialog, 1);
  await expect(dialog.getByRole("button", { name: "Worker 340" })).toHaveCount(
    2,
  );
});

test("every long group can be open while scrolling the whole task", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  for (let stop = 0; stop <= 40; stop += 1) {
    await scrollTo(dialog, stop / 40);
    const folds = dialog.locator('button[aria-expanded="false"]');
    while ((await folds.count()) > 0) {
      await folds.first().click();
      expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    }
    await assertRowsAtThreePoints(dialog);
  }
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
  }
});

test("the 340-worker bot alone stays virtualized through its full open list", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.onlyLargeBot());
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await dialog.getByRole("button", { name: "Show 330 more" }).first().click();
  for (const fraction of [0, 0.5, 1, 0.5, 0]) {
    await scrollTo(dialog, fraction);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    await assertMatchingRowsLevel(dialog);
  }
  await expect(dialog.getByRole("button", { name: "Worker 1" })).toHaveCount(2);
  await scrollTo(dialog, 1);
  await expect(dialog.getByRole("button", { name: "Worker 340" })).toHaveCount(
    2,
  );
});

test("the row at 200 stays searchable on both sides, becomes a bot, and stays visible in the phone form", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const matches = dialog.getByRole("button", { name: "Worker 200" });
  await expect(matches).toHaveCount(2);
  await expect(dialog.getByText("row 200 of 340")).toHaveCount(2);
  await page.evaluate(() => window.__largeTask.makeBot("worker-200"));
  await expect(matches).toHaveCount(2);
  const boxes = await Promise.all([matches.nth(0), matches.nth(1)].map(boxOf));
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await nextFrames(page, 2);
  await expect(dialog.getByRole("tablist")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Worker 200" })).toHaveCount(
    1,
  );
  await expect(
    dialog.getByRole("button", { name: "Worker 200" }),
  ).toBeInViewport();
  await expect(dialog.getByRole("tab", { name: /^Now/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const phoneBox = await dialog
    .getByRole("button", { name: "Worker 200" })
    .evaluate((element) => {
      const { y } = element.getBoundingClientRect();
      return { y };
    });
  expect(phoneBox.y).toBeGreaterThanOrEqual(0);
});

test("the first dictated text enters Find a chat and searches the lesson", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.focus();
  await page.keyboard.insertText("Worker 200");
  await expect(search).toHaveValue("Worker 200");
  await expect(dialog.getByRole("button", { name: "Worker 200" })).toHaveCount(
    2,
  );
});

test("a focused chat survives a fresh list after earlier rows are removed", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const matches = dialog.getByRole("button", { name: "Worker 200" });
  await expect(matches).toHaveCount(2);
  await matches.first().focus();
  await expect(matches.first()).toBeFocused();
  await search.fill("");
  await scrollTo(dialog, 1);
  await expect(matches).toHaveCount(2);
  await expect(matches.first()).not.toBeInViewport();

  await page.evaluate(() => window.__largeTask.removeFirstWorkers(199));

  await expect(matches).toHaveCount(2);
  await expect(matches.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(matches.nth(1)).toBeFocused();
});

test("fifty small list updates keep the search, scroll place and current names", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.fill("Worker 200");
  const list = listOf(dialog);
  const before = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight / 2;
    return element.scrollTop;
  });
  for (let update = 1; update <= 50; update += 1) {
    await page.evaluate((version) => {
      window.__largeTask.updateTitle(
        "worker-200",
        `Worker 200 revision ${String(version)}`,
      );
    }, update);
  }
  await expect(search).toHaveValue("Worker 200");
  await expect(
    dialog.getByRole("button", { name: "Worker 200 revision 50" }),
  ).toHaveCount(2);
  expect(
    Math.abs((await list.evaluate((element) => element.scrollTop)) - before),
  ).toBeLessThanOrEqual(1);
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
  const rows = dialog.getByRole("button", { name: "Worker 200" });
  await expect(rows).toHaveCount(2);
  const boxes = await Promise.all([rows.nth(0), rows.nth(1)].map(boxOf));
  expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
});

test("the wait becomes the lesson without moving the scrolled and lit row", async ({
  page,
}) => {
  const dialog = await openLesson(page, WAIT);
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await dialog.getByRole("button", { name: "Show 330 more" }).first().click();
  const worker = dialog.getByRole("button", { name: "Worker 200" }).first();
  await worker.click();
  const list = listOf(dialog);
  await scrollTo(dialog, 0.55);
  const top = (await boxOf(worker)).y;
  const scrollTop = await list.evaluate((element) => element.scrollTop);
  await page.evaluate(() => window.__largeTask.turnIntoLesson());
  await expect(
    dialog.getByRole("heading", { name: "What changed in this task" }),
  ).toBeVisible();
  await nextFrames(page, 2);
  expect(Math.abs((await boxOf(worker)).y - top)).toBeLessThanOrEqual(2);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  await expect(worker).toHaveAttribute("aria-pressed", "true");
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
  await expect(
    dialog.getByRole("button", { name: "Bulk worker 1" }),
  ).toHaveCount(2);
  await assertRowsAtThreePoints(dialog);
  await scrollTo(dialog, 1);
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
  await expect(
    dialog.getByRole("button", { name: "Bulk worker 300" }),
  ).toHaveCount(2);
  await assertRowsAtThreePoints(dialog);
});

test("done and refused rows stay drawn behind Show more", async ({ page }) => {
  const dialog = await openLesson(page, undefined);
  await dialog.getByRole("button", { name: "340 workers" }).click();
  await page.evaluate(() => {
    window.__largeTask.markDone("worker-200");
    window.__largeTask.refuse("worker-250");
  });
  await expect(dialog.getByRole("button", { name: "Worker 200" })).toHaveCount(
    2,
  );
  await expect(dialog.getByRole("button", { name: "Worker 250" })).toHaveCount(
    2,
  );
  expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
});

test("200 changed chats remain reachable by scrolling while at most 120 rows are drawn", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  await page.evaluate(() => window.__largeTask.makeManyBots(200));
  await dialog.getByRole("button", { name: "340 chats inside" }).click();
  await dialog.getByRole("button", { name: "Show 330 more" }).click();
  const reached = new Set<number>();
  for (let step = 0; step <= 24; step += 1) {
    await scrollTo(dialog, step / 24);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    const names = await listOf(dialog)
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
  await expect(dialog.getByRole("button", { name: "Worker 200" })).toHaveCount(
    2,
  );
  await page.evaluate(() => window.__largeTask.takeAway("worker-200"));
  await expect(dialog.getByRole("button", { name: "Worker 200" })).toHaveCount(
    0,
  );
});

test("Tab reaches Skip the list and Enter moves focus to Continue", async ({
  page,
}) => {
  const dialog = await openLesson(page, undefined);
  const search = dialog.getByRole("searchbox", { name: "Find a chat" });
  await search.focus();
  await page.keyboard.press("Tab");
  const skip = dialog.getByRole("button", { name: "Skip the list" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
});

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
    const beforePlace = await listOf(dialog).evaluate(
      (element) => element.scrollTop,
    );
    await tap(now);
    await scrollTo(dialog, 0.65);
    expect(await rowCount(dialog)).toBeLessThanOrEqual(120);
    await assertRowsAtThreePoints(dialog);
    const nowPlace = await listOf(dialog).evaluate(
      (element) => element.scrollTop,
    );
    await tap(before);
    await expect
      .poll(() => listOf(dialog).evaluate((element) => element.scrollTop))
      .toBe(beforePlace);
    await tap(now);
    await expect
      .poll(() => listOf(dialog).evaluate((element) => element.scrollTop))
      .toBe(nowPlace);
  });
});
