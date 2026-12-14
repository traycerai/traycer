import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A sent message's mention of a task, a file or a pull request is a chip that
// opens it: a click, a tap, Enter and Space on its focus (reached by Tab for a
// file or a link), while it keeps the size of the same chip where mentions do
// not open, and a drag across it still selects the message's text and opens
// nothing. Fixture `src/__tests__/browser/sent-mention-open.tsx`: plain and
// structured sent messages. The open path reports a `task_opened` event before
// it navigates, a file path or a link, which the fixture records in
// `window.__sentMention`.

declare global {
  interface Window {
    __sentMention?: {
      readonly opened: string[];
      readonly answered: string[];
      readonly files: string[];
      readonly links: string[];
      readonly notices: string[];
    };
  }
}

const OPENED = "task_opened:message_mention_chip";
const OPENING_ITEMS = ["plain-task", "structured-task"] as const;
const PULL_REQUEST = "https://github.com/traycerai/traycer/pull/12";
/** A file and a pull request, which a chip opens through the chat's own links. */
const FILE_AND_LINK_ITEMS = [
  { item: "plain-file", list: "files", what: "src/app.tsx" },
  { item: "structured-file", list: "files", what: "src/app.tsx" },
  { item: "plain-github", list: "links", what: PULL_REQUEST },
  { item: "structured-github", list: "links", what: PULL_REQUEST },
] as const;

async function openPage(page: Page): Promise<void> {
  await page.goto(fixture("sent-mention-open"));
  await expect(
    page.locator('[data-item="plain-task"] [data-composer-chip="mention"]'),
  ).toBeVisible();
  // A chip opens the task only once the host has answered its lookup.
  await expect
    .poll(() => page.evaluate(() => window.__sentMention?.answered.length ?? 0))
    .toBeGreaterThan(0);
  await nextFrames(page, 10);
}

function chipOf(page: Page, item: string): Locator {
  return page.locator(`[data-item="${item}"] [data-composer-chip="mention"]`);
}

function recorded(
  page: Page,
  list: "files" | "links" | "notices",
): Promise<string[]> {
  return page.evaluate((key) => [...(window.__sentMention?.[key] ?? [])], list);
}

function opened(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window.__sentMention?.opened ?? [])]);
}

async function boxSize(locator: Locator): Promise<string> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no box");
  return `${box.width.toFixed(1)}x${box.height.toFixed(1)}`;
}

test.describe("desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const item of OPENING_ITEMS) {
    test(`${item}: the chip is a button and a click on it opens the task`, async ({
      page,
    }) => {
      await openPage(page);
      const chip = chipOf(page, item);
      expect(await chip.evaluate((el) => el.tagName)).toBe("BUTTON");
      expect(await chip.evaluate((el) => getComputedStyle(el).cursor)).toBe(
        "pointer",
      );

      await chip.click();

      expect(await recorded(page, "notices")).toEqual([]);
      await expect.poll(() => opened(page)).toEqual([OPENED]);
    });

    test(`${item}: Enter and Space on the focused chip open the task`, async ({
      page,
    }) => {
      await openPage(page);
      await chipOf(page, item).focus();

      await page.keyboard.press("Enter");
      await expect.poll(() => opened(page)).toEqual([OPENED]);

      await page.keyboard.press("Space");
      await expect.poll(() => opened(page)).toEqual([OPENED, OPENED]);
    });
  }

  for (const item of OPENING_ITEMS) {
    test(`${item}: a drag that starts on the chip's icon and ends inside the same chip opens nothing, and a click still does`, async ({
      page,
    }) => {
      await openPage(page);
      const chip = chipOf(page, item);
      const icon = await chip.locator("svg").first().boundingBox();
      const box = await chip.boundingBox();
      if (icon === null || box === null) throw new Error("no chip box");
      const y = box.y + box.height / 2;

      await page.mouse.move(icon.x + icon.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 2, y, { steps: 8 });
      await page.mouse.up();
      await nextFrames(page, 5);
      expect(await opened(page)).toEqual([]);

      await chip.click();
      await expect.poll(() => opened(page)).toEqual([OPENED]);
    });
  }

  for (const item of OPENING_ITEMS) {
    test(`${item}: a drag pressed on the chip and released outside it opens nothing, and the first Enter and the first Space after it open the task`, async ({
      page,
    }) => {
      await openPage(page);
      const chip = chipOf(page, item);
      const icon = await chip.locator("svg").first().boundingBox();
      const box = await chip.boundingBox();
      if (icon === null || box === null) throw new Error("no chip box");

      await page.mouse.move(icon.x + icon.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 200, box.y + 120, { steps: 8 });
      await page.mouse.up();
      await nextFrames(page, 5);
      expect(await opened(page)).toEqual([]);

      await chip.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => opened(page)).toEqual([OPENED]);

      await page.mouse.move(icon.x + icon.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 200, box.y + 120, { steps: 8 });
      await page.mouse.up();
      await chip.focus();
      await page.keyboard.press("Space");
      await expect.poll(() => opened(page)).toEqual([OPENED, OPENED]);
    });
  }

  for (const item of ["plain-file", "structured-file"]) {
    test(`${item}: a click on the chip opens the file as a file link in the chat does`, async ({
      page,
    }) => {
      await openPage(page);
      const chip = chipOf(page, item);
      expect(await chip.evaluate((el) => el.tagName)).toBe("BUTTON");

      await chip.click();

      await expect.poll(() => recorded(page, "files")).toEqual(["src/app.tsx"]);
    });
  }

  for (const item of ["plain-github", "structured-github"]) {
    test(`${item}: a click on the chip opens the pull request as a GitHub link`, async ({
      page,
    }) => {
      await openPage(page);
      await chipOf(page, item).click();

      await expect.poll(() => recorded(page, "links")).toEqual([PULL_REQUEST]);
    });
  }

  for (const { item, list, what } of FILE_AND_LINK_ITEMS) {
    test(`${item}: Tab reaches the chip, then Enter and Space open it`, async ({
      page,
    }) => {
      await openPage(page);
      const chip = chipOf(page, item);
      await page.locator("body").click({ position: { x: 1, y: 1 } });
      for (let presses = 0; presses < 40; presses += 1) {
        await page.keyboard.press("Tab");
        if (await chip.evaluate((el) => el === document.activeElement)) break;
      }
      await expect(chip).toBeFocused();

      await page.keyboard.press("Enter");
      await expect.poll(() => recorded(page, list)).toEqual([what]);

      await page.keyboard.press("Space");
      await expect.poll(() => recorded(page, list)).toEqual([what, what]);
    });

    test(`${item}: a drag across the message selects its text and opens nothing`, async ({
      page,
    }) => {
      await openPage(page);
      const row = page.locator(`[data-item="${item}"]`);
      const box = await row.boundingBox();
      if (box === null) throw new Error("no row box");
      const y = box.y + box.height / 2;

      await page.mouse.move(box.x + 1, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 40, y, { steps: 20 });
      await page.mouse.up();
      await nextFrames(page, 3);

      const selected = await page.evaluate(
        () => window.getSelection()?.toString() ?? "",
      );
      expect(selected).toContain("Before");
      expect(selected).toContain("after text");
      expect(await recorded(page, "files")).toEqual([]);
      expect(await recorded(page, "links")).toEqual([]);
    });
  }

  test("a folder, a git ref and a worktree stay spans that open nothing", async ({
    page,
  }) => {
    await openPage(page);
    for (const item of ["plain-folder", "plain-git", "plain-worktree"]) {
      const chip = chipOf(page, item);
      expect(await chip.evaluate((el) => el.tagName)).toBe("SPAN");
      await chip.click();
    }
    await nextFrames(page, 5);
    expect(await recorded(page, "files")).toEqual([]);
    expect(await recorded(page, "links")).toEqual([]);
    expect(await opened(page)).toEqual([]);
  });

  test("a chip where mentions do not open stays a span that opens nothing", async ({
    page,
  }) => {
    await openPage(page);
    for (const item of ["plain-task-closed", "structured-task-preview"]) {
      const chip = chipOf(page, item);
      expect(await chip.evaluate((el) => el.tagName)).toBe("SPAN");
      await chip.click();
    }
    await nextFrames(page, 5);
    expect(await opened(page)).toEqual([]);
  });

  test("an opening chip has the size of the same chip where mentions do not open", async ({
    page,
  }) => {
    await openPage(page);
    expect(await boxSize(chipOf(page, "plain-task"))).toBe(
      await boxSize(chipOf(page, "plain-task-closed")),
    );
    const structured = chipOf(page, "structured-task");
    const sameLabel = chipOf(page, "structured-folder-same-label");
    expect(await structured.evaluate((el) => el.tagName)).toBe("BUTTON");
    expect(await sameLabel.evaluate((el) => el.tagName)).toBe("SPAN");
    expect(await boxSize(structured)).toBe(await boxSize(sameLabel));
  });

  for (const item of OPENING_ITEMS) {
    test(`${item}: a drag that starts before the chip and ends after it selects the text and opens nothing, and copies the chip's twin text`, async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await openPage(page);
      const row = page.locator(`[data-item="${item}"]`);
      const box = await row.boundingBox();
      if (box === null) throw new Error("no row box");
      const y = box.y + box.height / 2;

      await page.mouse.move(box.x + 1, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 40, y, { steps: 20 });
      await page.mouse.up();
      await nextFrames(page, 3);

      const selected = await page.evaluate(
        () => window.getSelection()?.toString() ?? "",
      );
      expect(selected).toContain("Before");
      expect(selected).toContain("after text");
      expect(await opened(page)).toEqual([]);

      await page.keyboard.press("ControlOrMeta+c");
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toContain("Before");
      expect(copied).toContain("epic:task-2");
      expect(copied).toContain("after text");
    });
  }
});

test.describe("phone 390x844", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("a tap on a file chip opens the file, and on a GitHub chip opens the link", async ({
    page,
  }) => {
    await openPage(page);

    await chipOf(page, "plain-file").tap();
    await expect.poll(() => recorded(page, "files")).toEqual(["src/app.tsx"]);

    await chipOf(page, "plain-github").tap();
    await expect.poll(() => recorded(page, "links")).toEqual([PULL_REQUEST]);
  });

  for (const item of OPENING_ITEMS) {
    test(`${item}: a tap on the chip opens the task`, async ({ page }) => {
      await openPage(page);

      await chipOf(page, item).tap();

      await expect.poll(() => opened(page)).toEqual([OPENED]);
    });
  }
});
