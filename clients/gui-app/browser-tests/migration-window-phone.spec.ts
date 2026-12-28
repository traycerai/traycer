import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  boxOf,
  centreOf,
  fixture,
  isHitAtCentre,
  nextFrames,
  settledLayer,
} from "./support/fixtures.ts";
import { swipeVertically } from "./support/touch.ts";
import { setInsets } from "./support/viewport-insets.ts";

/** The buttons at the foot of each window, the lowest last. */
const MIGRATION_WINDOWS = [
  {
    mode: "wait",
    title: "Migrating your task",
    now: /^After/,
    foot: ["Close"],
  },
  {
    mode: "lesson",
    title: "What changed in this task",
    now: /^Now/,
    foot: ["Continue"],
  },
  {
    mode: "failure",
    title: "Migration didn't finish",
    now: /^After/,
    foot: ["Close", "Retry"],
  },
  {
    mode: "final-failure",
    title: "Migration didn't finish",
    now: /^After/,
    foot: ["Close"],
  },
] as const;
const CHATS_WINDOW = {
  mode: "chats",
  title: "Bots, threads and workers",
  foot: ["Done"],
} as const;

const PHONE = { width: 360, height: 640 };
const UPPER_EDGE = 47;
const LOWER_EDGE = 34;

test.use({ hasTouch: true });

async function openWindow(
  page: Page,
  pageName: "migration-window-phone" | "migration-window-phone-installed",
  shown: { readonly mode: string; readonly title: string },
): Promise<Locator> {
  await page.goto(`${fixture(pageName)}?mode=${shown.mode}`);
  const dialog = page.getByRole("dialog", { name: shown.title });
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const { name, viewport, letters } of [
  { name: "upright", viewport: PHONE, letters: "16px" },
  {
    name: "on its side with large letters",
    viewport: { width: 640, height: 360 },
    letters: "20px",
  },
]) {
  test(`the tabs and buttons of the migration's windows stay in reach on a phone ${name}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    for (const shown of MIGRATION_WINDOWS) {
      const dialog = await openWindow(page, "migration-window-phone", shown);
      await page.addStyleTag({ content: `html { font-size: ${letters}; }` });
      const foot = shown.foot.map((label) =>
        dialog.getByRole("button", { name: label }),
      );
      for (const control of foot) {
        await expect(control).toBeVisible();
        expect(await isHitAtCentre(control)).toBe(true);
      }
      await dialog.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await nextFrames(page, 2);
      for (const control of [
        dialog.getByRole("tab", { name: /^Before/ }),
        dialog.getByRole("tab", { name: shown.now }),
        ...foot,
      ]) {
        await expect(control).toBeVisible();
        expect(await isHitAtCentre(control)).toBe(true);
      }
    }
  });
}

test("the installed app's windows fill a wide screen and stay clear of its lower edge", async ({
  page,
}) => {
  const screen = { width: 1024, height: 768 };
  await page.setViewportSize(screen);
  for (const shown of [...MIGRATION_WINDOWS, CHATS_WINDOW]) {
    const dialog = await openWindow(
      page,
      "migration-window-phone-installed",
      shown,
    );
    await setInsets(page, { top: UPPER_EDGE, left: 0, right: 0 });
    await page.addStyleTag({
      content: `:root { --safe-area-inset-bottom: ${String(LOWER_EDGE)}px !important; }`,
    });
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await expect(dialog).toHaveCSS("border-radius", "0px");
    // It grows into its place as it opens.
    await expect
      .poll(() => boxOf(dialog))
      .toMatchObject({ x: 0, width: screen.width });
    const windowBox = await boxOf(dialog);
    expect(windowBox.y).toBeGreaterThanOrEqual(UPPER_EDGE);
    expect(windowBox.y + windowBox.height).toBe(screen.height);
    const lowest = await boxOf(
      dialog.getByRole("button", { name: shown.foot.at(-1) }),
    );
    expect(lowest.y + lowest.height).toBeLessThanOrEqual(
      screen.height - LOWER_EDGE,
    );
  }
});

test("each tab comes back where it was left, and a chat pressed under Before is lit under Now", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const dialog = await openWindow(
    page,
    "migration-window-phone",
    MIGRATION_WINDOWS[1],
  );
  const scrolledTo = (): Promise<number> =>
    dialog.evaluate((element) => element.scrollTop);
  const before = dialog.getByRole("tab", { name: /^Before/ });
  const now = dialog.getByRole("tab", { name: /^Now/ });

  await before.click();
  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await nextFrames(page, 2);
  const left = await scrolledTo();
  await now.click();
  await expect.poll(scrolledTo).toBeLessThan(left);
  await before.click();
  await expect.poll(scrolledTo).toBe(left);

  await dialog.getByRole("button", { name: "Webhook handler" }).click();
  await expect(now).toHaveAttribute("aria-selected", "true");
  await expect(
    dialog.getByRole("button", { name: "Webhook handler" }),
  ).toHaveAttribute("aria-pressed", "true");

  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await nextFrames(page, 2);
  await before.click();
  await expect(before).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "Webhook handler" }).click();
  await expect(now).toHaveAttribute("aria-selected", "true");
  const jumpedWorker = dialog.getByRole("button", {
    name: "Webhook handler",
  });
  await expect(jumpedWorker).toHaveAttribute("aria-pressed", "true");
  expect(await isHitAtCentre(jumpedWorker)).toBe(true);
});

test("a tap on a worker or a thread brings its list up, a scroll over it does not, and a tap beside or a pull closes it", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const dialog = await openWindow(page, "migration-window-phone", CHATS_WINDOW);
  await expect(
    dialog.getByText("Tap a thread or worker to change it"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "2 workers" }).click();
  const worker = dialog.getByRole("button", { name: "Webhook handler" });
  const lists = page.getByRole("dialog", { name: /^Change to… / });

  const finger = await centreOf(worker);
  await swipeVertically(page, finger.x, finger.y, finger.y - 60);
  await expect
    .poll(async () => (await centreOf(worker)).y)
    .toBeLessThan(finger.y);
  await nextFrames(page, 2);
  await expect(lists).toHaveCount(0);
  await expect(worker).toHaveAttribute("aria-pressed", "false");

  await worker.tap();
  const list = page.getByRole("dialog", {
    name: "Change to… Webhook handler",
  });
  await expect(list.getByRole("option")).toHaveText([
    "Make thread…",
    "Make bot…",
  ]);
  const tapBeside = (): Promise<void> =>
    page
      .locator('[data-slot="drawer-overlay"]')
      .click({ position: { x: 12, y: 12 } });
  await tapBeside();
  await expect(lists).toHaveCount(0);

  await dialog.getByRole("button", { name: "Refund rules" }).tap();
  await expect(
    page
      .getByRole("dialog", { name: "Change to… Refund rules" })
      .getByRole("option"),
  ).toHaveText(["Make bot…"]);
  await tapBeside();
  await expect(lists).toHaveCount(0);

  await page.clock.install();
  await dialog.getByRole("button", { name: "Webhook tests" }).tap();
  const title = page.getByRole("heading", { name: "Change to… Webhook tests" });
  await settledLayer(page, lists);
  // The drawer takes no pull in the first half second, by the page's clock.
  await page.clock.fastForward(500);
  const grip = await centreOf(title);
  await swipeVertically(page, grip.x, grip.y, PHONE.height - 2);
  await expect(lists).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test("Canceling Make bot returns focus to the tapped worker without blocking another tap", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await openWindow(page, "migration-window-phone", CHATS_WINDOW);
  const dialog = page.locator('[data-slot="dialog-content"]').first();
  await dialog.getByRole("button", { name: "2 workers" }).tap();
  const worker = dialog.locator("button").filter({ hasText: "Webhook tests" });
  const listScrollArea = dialog.locator("div.overflow-y-auto").last();
  const maxScroll = await listScrollArea.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(maxScroll).toBeGreaterThan(0);
  const initialListPlace = Math.min(60, maxScroll);
  await listScrollArea.evaluate((element, scrollTop) => {
    element.scrollTop = scrollTop;
  }, initialListPlace);
  await expect
    .poll(() => listScrollArea.evaluate((element) => element.scrollTop))
    .toBe(initialListPlace);
  await expect(worker).toBeVisible();
  await worker.scrollIntoViewIfNeeded();
  const initialWindowPlace = await dialog.evaluate(
    (element) => element.scrollTop,
  );
  const placeWhenChoiceOpened = await listScrollArea.evaluate(
    (element) => element.scrollTop,
  );
  await worker.tap();
  const list = page.getByRole("dialog", {
    name: "Change to… Webhook tests",
  });
  await expect(list).toBeVisible();
  await list.getByRole("option", { name: "Make bot…" }).tap();
  await expect(list).toHaveCount(0);
  await expect(page.locator('[data-slot="drawer-content"]')).toHaveCount(0);

  const question = page.getByRole("dialog", {
    name: "Make “Webhook tests” a bot?",
  });
  const cancel = question.getByRole("button", { name: "Cancel" });
  const makeBot = question.getByRole("button", { name: "Make bot" });
  expect(await isHitAtCentre(cancel)).toBe(true);
  expect(await isHitAtCentre(makeBot)).toBe(true);
  await cancel.tap();
  await expect(question).toHaveCount(0);
  await expect(worker).toBeFocused();
  expect(await dialog.evaluate((element) => element.scrollTop)).toBe(
    initialWindowPlace,
  );
  expect(await listScrollArea.evaluate((element) => element.scrollTop)).toBe(
    placeWhenChoiceOpened,
  );

  await dialog.getByRole("button", { name: "Webhook handler" }).tap();
  await expect(
    page.getByRole("dialog", { name: "Change to… Webhook handler" }),
  ).toBeVisible();
});
