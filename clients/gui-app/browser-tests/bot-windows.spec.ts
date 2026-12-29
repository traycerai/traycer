import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// The Archive bot and Delete bot windows, at 1280 and in the phone's 390: what
// they list and in which order, that nothing is wider than the window, that the
// buttons stay on the screen however long the list is, and where the focus
// opens. Then "Don't ask again" from the real row menu: the next press acts
// with no window, and each window keeps its own answer.

const SIZES = [
  { name: "1280", width: 1280, height: 900, phone: false },
  { name: "390", width: 390, height: 844, phone: true },
] as const;
/** The space a window keeps to the screen's edge above and below. */
const EDGE = 16;
const TRIAGE = "bot-triage";
const RELEASE = "bot-release";
const DOCS = "bot-docs";

const REMOVED = [
  "Removed for good",
  ...["Channels", "Slack", "@Incident triage"],
  ...["GitLab", "@incident-triage-acme"],
  ...["Triggers", "Sentry", "All projects · Issue created · All levels"],
  ...["Sentry", "checkout-web · Issue created · Fatal"],
];
const ARCHIVE = [
  ...["Archived with it", "1 thread, 1 worker", ...REMOVED],
  "You can bring back the bot, its thread and its worker.",
  ...["Don't ask again", "Cancel"],
];
const LINES = {
  archive: ["Archive Incident triage?", ...ARCHIVE, "Archive"],
  busy: [
    ...["Archive Incident triage?", "Sentry triage", "is working"],
    ...[...ARCHIVE, "Stop & archive"],
  ],
  delete: [
    ...["Delete Incident triage?", "Deleted with it"],
    ...["Chat history, 1 thread, 1 worker", ...REMOVED],
    "This can't be undone.",
    ...["Don't ask again", "Cancel", "Delete"],
  ],
};

test.use({ locale: "en-US", timezoneId: "UTC" });

async function openWindow(page: Page, query: string): Promise<Locator> {
  await page.goto(`${fixture("bot-windows")}?${query}`);
  const dialog = confirmWindow(page);
  await expect(dialog.getByTestId("bot-rules-list")).toBeVisible();
  await expect(dialog.getByTestId("confirm-action")).toBeEnabled();
  await nextFrames(page, 4);
  return dialog;
}

function confirmWindow(page: Page): Locator {
  return page.getByTestId("confirm-destructive-dialog");
}

/** The window's text, in reading order, one entry a line. */
async function linesOf(dialog: Locator): Promise<ReadonlyArray<string>> {
  return (await dialog.innerText())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function expectNoSidewaysScroll(dialog: Locator): Promise<void> {
  const wider = await dialog.evaluate((node) =>
    [document.documentElement, node, ...node.querySelectorAll("*")]
      .filter(
        (element) =>
          element.scrollWidth > element.clientWidth &&
          (element === document.documentElement ||
            /auto|scroll/.test(getComputedStyle(element).overflowX)),
      )
      .map((element) => element.outerHTML.slice(0, 120)),
  );
  expect(wider).toEqual([]);
}

async function expectInsideScreen(page: Page, target: Locator): Promise<void> {
  const size = page.viewportSize();
  if (size === null) throw new Error("the page has no size");
  const box = await boxOf(target);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
}

async function expectButtons(
  page: Page,
  dialog: Locator,
  phone: boolean,
): Promise<void> {
  const cancel = dialog.getByTestId("confirm-cancel");
  const action = dialog.getByTestId("confirm-action");
  await expectInsideScreen(page, cancel);
  await expectInsideScreen(page, action);
  if (!phone) return;
  const [cancelBox, actionBox] = [await boxOf(cancel), await boxOf(action)];
  expect(Math.abs(cancelBox.width - actionBox.width)).toBeLessThan(1);
  expect(cancelBox.y).toBe(actionBox.y);
  expect(cancelBox.height).toBeGreaterThanOrEqual(44);
  expect(actionBox.height).toBeGreaterThanOrEqual(44);
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

async function openList(page: Page, phone: boolean): Promise<void> {
  await page.goto(
    `${fixture("bot-windows")}?mode=menu${phone ? "&drawer=1" : ""}`,
  );
  await expect(botRow(page, TRIAGE)).toBeVisible();
}

function botRow(page: Page, botId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${botId}"]`,
  );
}

/** Presses an entry of the bot's row menu: its "…", or a long press on touch. */
async function press(
  page: Page,
  phone: boolean,
  view: "archive" | "delete",
  botId: string,
): Promise<void> {
  const entry = page.getByTestId(`task-panel-bot-${view}-${botId}`);
  if (!phone) {
    await page.getByTestId(`epic-sidebar-more-${botId}`).click();
    await entry.click();
    return;
  }
  const row = botRow(page, botId);
  const box = await boxOf(row);
  const touch = {
    pointerType: "touch",
    pointerId: 7,
    isPrimary: true,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  };
  await row.dispatchEvent("pointerdown", touch);
  await expect(entry).toBeVisible();
  await row.dispatchEvent("pointerup", touch);
  await entry.tap();
}

/** Ticks "Don't ask again" in the window the press opened, and confirms. */
async function tickAndConfirm(page: Page): Promise<void> {
  const dialog = confirmWindow(page);
  await dialog.getByRole("checkbox", { name: "Don't ask again" }).check();
  await dialog.getByTestId("confirm-action").click();
  await expect(dialog).toHaveCount(0);
}

/** Notes every window that is drawn from now on, however briefly. */
async function watchForWindows(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const seen: Element[] = [];
    new MutationObserver((records) => {
      for (const { addedNodes } of records)
        for (const node of addedNodes)
          if (
            node instanceof Element &&
            (node.matches('[role="dialog"], [role="alertdialog"]') ||
              node.querySelector('[role="dialog"], [role="alertdialog"]') !==
                null)
          )
            seen.push(node);
      document.documentElement.dataset.windowsSeen = String(seen.length);
    }).observe(document.body, { childList: true, subtree: true });
    document.documentElement.dataset.windowsSeen = "0";
  });
  return async () =>
    Number(await page.locator("html").getAttribute("data-windows-seen"));
}

function archived(page: Page): Promise<ReadonlyArray<string> | undefined> {
  return page.evaluate(() => window.__botWindowsProbe?.archived());
}

function deleted(page: Page): Promise<ReadonlyArray<string> | undefined> {
  return page.evaluate(() => window.__botWindowsProbe?.deleted());
}

for (const { name, width, height, phone } of SIZES) {
  test.describe(name, () => {
    test.use({ viewport: { width, height }, hasTouch: phone, isMobile: phone });

    for (const mode of ["archive", "busy", "delete"] as const) {
      test(`${mode}: lists what goes in the board's order, and fits`, async ({
        page,
      }, testInfo) => {
        const dialog = await openWindow(page, `mode=${mode}`);

        expect(await linesOf(dialog)).toEqual(LINES[mode]);
        await expect(dialog.getByTestId("confirm-cancel")).toBeFocused();
        await expect(
          dialog.getByRole("checkbox", { name: "Don't ask again" }),
        ).not.toBeChecked();
        await expectNoSidewaysScroll(dialog);
        await expectButtons(page, dialog, phone);
        await picture(page, testInfo, `${mode}-${name}`);
      });
    }

    for (const mode of ["archive", "delete"] as const) {
      test(`${mode}: GitLab is listed by the bot's names there`, async ({
        page,
      }, testInfo) => {
        const dialog = await openWindow(page, `mode=${mode}&list=gitlab`);

        const row = dialog.getByRole("listitem").filter({ hasText: "GitLab" });
        await expect(row).toHaveText(
          "GitLab@incident-triage-acme@incident-triage-northwind",
        );
        await expectNoSidewaysScroll(dialog);
        await expectButtons(page, dialog, phone);
        await picture(page, testInfo, `${mode}-gitlab-${name}`);
      });

      test(`${mode}: a long list scrolls inside the window`, async ({
        page,
      }, testInfo) => {
        const dialog = await openWindow(page, `mode=${mode}&list=long`);
        const last = dialog.getByText("Deploy hook 16");

        const box = await boxOf(dialog);
        expect(box.y).toBeGreaterThanOrEqual(EDGE);
        expect(box.y + box.height).toBeLessThanOrEqual(height - EDGE);
        await expect(last).not.toBeInViewport();
        await expectButtons(page, dialog, phone);
        await picture(page, testInfo, `${mode}-long-${name}`);

        await dialog.getByTestId("bot-rules-list").hover();
        await page.mouse.wheel(0, 5_000);
        await expect(last).toBeInViewport();
        await expectButtons(page, dialog, phone);
        await expectNoSidewaysScroll(dialog);
      });
    }

    test("after Archive's box is ticked, Archive asks no more and Delete still does", async ({
      page,
    }) => {
      await openList(page, phone);
      await press(page, phone, "archive", TRIAGE);
      await tickAndConfirm(page);
      await expect.poll(() => archived(page)).toContain(TRIAGE);
      const windowsSeen = await watchForWindows(page);

      await press(page, phone, "archive", RELEASE);

      await expect(botRow(page, RELEASE)).toHaveCount(0);
      expect((await archived(page))?.at(-1)).toBe(RELEASE);
      await expect
        .poll(() => page.evaluate(() => window.__botWindowsProbe?.removed()))
        .toHaveProperty(RELEASE, ["77777777-7777-4777-8777-777777777777"]);
      expect(await windowsSeen()).toBe(0);

      await press(page, phone, "delete", DOCS);
      await expect(confirmWindow(page)).toContainText("Delete Docs writer?");
      expect(await windowsSeen()).toBeGreaterThan(0);
      expect(await deleted(page)).toEqual([]);
    });

    test("after Delete's box is ticked, Delete asks no more and Archive still does", async ({
      page,
    }) => {
      await openList(page, phone);
      await press(page, phone, "delete", TRIAGE);
      await tickAndConfirm(page);
      await expect.poll(() => deleted(page)).toContain(TRIAGE);
      const windowsSeen = await watchForWindows(page);

      await press(page, phone, "delete", RELEASE);

      await expect(botRow(page, RELEASE)).toHaveCount(0);
      expect((await deleted(page))?.at(-1)).toBe(RELEASE);
      expect(await windowsSeen()).toBe(0);

      await press(page, phone, "archive", DOCS);
      await expect(confirmWindow(page)).toContainText("Archive Docs writer?");
      expect(await windowsSeen()).toBeGreaterThan(0);
      expect(await archived(page)).toEqual([]);
    });

    test("a Delete that asks no more deletes nothing while a worker works, and says why", async ({
      page,
    }, testInfo) => {
      await openList(page, phone);
      await press(page, phone, "delete", RELEASE);
      await tickAndConfirm(page);
      await expect.poll(() => deleted(page)).toEqual([RELEASE]);

      await press(page, phone, "delete", DOCS);

      const toast = page.getByText(
        "“Screenshot refresh” is working. Stop it first.",
      );
      await expect(toast).toBeInViewport({ ratio: 1 });
      await expect(confirmWindow(page)).toHaveCount(0);
      expect(await deleted(page)).toEqual([RELEASE]);
      await expect(botRow(page, DOCS)).toBeAttached();
      await picture(page, testInfo, `delete-refused-${name}`);
    });
  });
}
