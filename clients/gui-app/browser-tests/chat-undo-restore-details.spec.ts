import { expect, test, type Locator, type Page } from "@playwright/test";

import { chromeLaunchOptions, fixture } from "./support/fixtures.ts";
import { dragFinger } from "./support/phone-artifact.ts";

// "Restore details" with more files than fit, on the real chat tile. Sonner
// closes a message after four seconds and takes every drag on it as a swipe, so
// the claims need real layout and real input: the list scrolls by wheel, touch
// and key, no scroll moves or closes the message, and it stays until the person
// closes it, leaves the chat or undoes again. Which words it shows is proven in
// Vitest (`chat-tile-session-state.test.ts`).

const LONGER_THAN_A_MESSAGE_STAYS_MS = 4_500;
const REASONS = [
  ["skipped", "path_moved"],
  ["skipped", "outside_root"],
  ["skipped", "not_undoable"],
  ["failed", "blob_missing"],
  ["failed", "kept_only_copy"],
  ["failed", "fs_error"],
] as const;
/** A box that ends between two pixels is never counted as all in view. */
const WHOLE = 0.99;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 780 };
/** The page with a second chat, which it opens first. */
const SECOND_CHAT = "?sibling";

// A fine, hovering pointer on every runner; the touch tests emulate a phone.
const MOUSE_INPUT_ARGS = [
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
];

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  launchOptions: {
    ...chromeLaunchOptions(MOUSE_INPUT_ARGS),
    // Scroll bars as people see them.
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

interface Details {
  readonly toast: Locator;
  readonly list: Locator;
  readonly close: Locator;
}

/** Opens the details of an undo that left `count` files alone. */
async function openDetails(page: Page, count: number): Promise<Details> {
  await openChat(page, "");
  await undo(page, count);
  return showDetails(page);
}

/** The chat, which takes an undo's outcome once it knows what kind it is. */
async function openChat(page: Page, options: string): Promise<void> {
  await page.clock.install();
  await page.goto(fixture("chat-unlabelled-closed") + options);
  await page.waitForFunction(() => window.__unlabelledClosed?.ready);
  if (options === SECOND_CHAT) {
    await expect(page.getByText("The previous conversation")).toBeVisible();
    await switchChats(page);
  }
  await expect(page.getByText("An earlier message")).toBeVisible();
  await page.evaluate(() => window.__unlabelledClosed?.stateKind("bot"));
}

async function switchChats(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Switch bot" }).click();
}

/** The host answers an undo that left `count` files alone. */
async function undo(page: Page, count: number): Promise<void> {
  const results = Array.from({ length: count }, (_, index) => {
    const [status, reason] = REASONS[index % REASONS.length];
    return {
      filePath: `/workspace/sample-app/src/modules/module-${String(index + 1)}/index.ts`,
      status,
      operation: "edit" as const,
      reason,
    };
  });
  await page.evaluate(
    (left) => window.__unlabelledClosed?.restoreCompleted(left),
    results,
  );
}

async function showDetails(page: Page): Promise<Details> {
  const toasts = page.locator("[data-sonner-toast]");
  await toasts.getByRole("button", { name: "Show details" }).click();
  const toast = toasts.filter({ hasText: "Restore details" });
  await expect(toast).toHaveAttribute("data-mounted", "true");
  await page.waitForFunction("document.getAnimations().length === 0");
  return {
    toast,
    list: toast.getByRole("list", { name: "Files that were not restored" }),
    close: toast.getByRole("button", { name: "Close toast" }),
  };
}

/** How far the list is scrolled, and how far it can be. */
function scrolled(list: Locator): Promise<{ top: number; most: number }> {
  return list.evaluate((element) => ({
    top: element.scrollTop,
    most: element.scrollHeight - element.clientHeight,
  }));
}

async function outlastTheMessage(page: Page): Promise<void> {
  await page.clock.runFor(LONGER_THAN_A_MESSAGE_STAYS_MS);
}

async function boxOf(
  target: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("not on the page");
  return box;
}

for (const [name, size] of [
  ["desktop", DESKTOP],
  ["phone", PHONE],
] as const) {
  test(`at a ${name} width, six files show without scrolling`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { toast, list } = await openDetails(page, 6);

    expect(await scrolled(list)).toEqual({ top: 0, most: 0 });
    await expect(list.getByRole("listitem")).toHaveCount(6);
    await expect(toast).toBeInViewport({ ratio: WHOLE });
  });

  test(`at a ${name} width, thirty files scroll between the title and the edge`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { toast, list, close } = await openDetails(page, 30);
    await toast.hover();

    await expect(toast).toBeInViewport({ ratio: WHOLE });
    await expect(close).toBeInViewport({ ratio: WHOLE });
    expect((await scrolled(list)).most).toBeGreaterThan(0);

    await page.mouse.wheel(0, 10_000);
    await expect(list.getByRole("listitem").last()).toBeInViewport({
      ratio: WHOLE,
    });
    await outlastTheMessage(page);
    await expect(toast.getByText("Restore details")).toBeInViewport();
    await close.click();
    await expect(toast).toHaveCount(0);
  });
}

test("the keyboard reaches the list and scrolls it to its end", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const { toast, list, close } = await openDetails(page, 30);

  // Sonner's own key to its messages. The close button comes before the list.
  await page.keyboard.press("Alt+T");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(list).toBeFocused();
  await page.keyboard.press("End");

  await expect(list.getByRole("listitem").last()).toBeInViewport({
    ratio: WHOLE,
  });
  await outlastTheMessage(page);
  await expect(toast).toBeInViewport({ ratio: WHOLE });
});

test("pulling the scroll bar scrolls the list and leaves the message in place", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const { toast, list } = await openDetails(page, 30);
  await toast.hover();
  const before = await boxOf(toast);
  const box = await boxOf(list);
  const barWidth = await list.evaluate(
    (element) => element.getBoundingClientRect().width - element.clientWidth,
  );
  expect(barWidth).toBeGreaterThan(0);
  const x = box.x + box.width - barWidth / 2;

  // Below the arrow button that some systems draw above the bar.
  await page.mouse.move(x, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 180, { steps: 8 });
  await page.mouse.up();
  // Sonner would pull the message along now if it still held the press.
  await page.mouse.move(box.x + 20, box.y + 300, { steps: 8 });

  await expect.poll(async () => (await scrolled(list)).top).toBeGreaterThan(0);
  expect(await boxOf(toast)).toEqual(before);
});

test("the details of one undo close when the next one ends", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const { toast, list } = await openDetails(page, 30);
  await outlastTheMessage(page);
  await expect(toast).toHaveCount(1);

  await undo(page, 2);
  await expect(toast).toHaveCount(0);

  await showDetails(page);
  await expect(toast).toHaveCount(1);
  await expect(list.getByRole("listitem")).toHaveCount(2);
});

test("the details close with their chat and stay away when it is opened again", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await openChat(page, SECOND_CHAT);
  await undo(page, 30);
  const { toast } = await showDetails(page);

  await switchChats(page);
  await expect(page.getByText("The previous conversation")).toBeVisible();
  await expect(toast).toHaveCount(0);

  await switchChats(page);
  await expect(page.getByText("An earlier message")).toBeVisible();
  await expect(toast).toHaveCount(0);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("scrolling the list neither moves nor closes the message", async ({
    page,
  }) => {
    const { toast, list } = await openDetails(page, 30);
    const before = await boxOf(toast);
    const box = await boxOf(list);
    const x = box.x + box.width / 2;
    const top = { x, y: box.y + 40 };
    const bottom = { x, y: box.y + box.height - 40 };

    await dragFinger(page, bottom, top);
    const { top: furthest } = await scrolled(list);
    expect(furthest).toBeGreaterThan(0);
    await outlastTheMessage(page);
    expect(await boxOf(toast)).toEqual(before);

    // Part of the way back: down is the way a swipe closes the message, and a
    // tap is the touch that could finish one.
    await dragFinger(page, top, { x, y: top.y + 90 });
    expect((await scrolled(list)).top).toBeLessThan(furthest);
    await page.touchscreen.tap(x, top.y);
    expect(await boxOf(toast)).toEqual(before);

    // And on past the start of the list.
    await dragFinger(page, top, bottom);
    await dragFinger(page, top, bottom);
    expect((await scrolled(list)).top).toBe(0);
    await page.touchscreen.tap(x, top.y);
    await outlastTheMessage(page);
    expect(await boxOf(toast)).toEqual(before);
  });

  for (const way of ["a swipe on the title", "the close button"] as const) {
    test(`a swipe on a long list leaves the message, and ${way} closes it`, async ({
      page,
    }) => {
      const { toast, list, close } = await openDetails(page, 30);
      const before = await boxOf(toast);
      const box = await boxOf(list);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await dragFinger(page, { x, y }, { x, y: y - 120 });
      expect((await scrolled(list)).top).toBeGreaterThan(0);

      await dragFinger(page, { x: box.x + 20, y }, { x: box.x + 220, y });
      await outlastTheMessage(page);
      expect(await boxOf(toast)).toEqual(before);

      if (way === "the close button") await close.tap();
      else {
        const title = await boxOf(toast.getByText("Restore details"));
        const from = { x: title.x + 10, y: title.y + title.height / 2 };
        await dragFinger(page, from, { x: from.x + 200, y: from.y });
      }
      await expect(toast).toHaveCount(0);
    });
  }

  test("a downward swipe on a short list still closes the message", async ({
    page,
  }) => {
    const { toast, list } = await openDetails(page, 2);
    const box = await boxOf(list);
    const x = box.x + box.width / 2;

    await dragFinger(page, { x, y: box.y + 10 }, { x, y: box.y + 110 });

    await expect(toast).toHaveCount(0);
  });
});

for (const count of [1, 6]) {
  test(`an edit with Revert opens details for the ${count} files it kept`, async ({
    page,
  }) => {
    await openChat(page, "?personal&known");
    const names = [
      "launch",
      "checklist",
      "schedule",
      "speakers",
      "tickets",
      "venue",
    ]
      .slice(0, count)
      .map((name) => `drafts/${name}.md`);
    await page.evaluate((files) => {
      window.__unlabelledClosed?.editWithRevert([
        {
          filePath: "/fixture/project/other.md",
          operation: "edit",
          status: "restored",
          reason: null,
        },
        ...files.map((file) => ({
          filePath: "/fixture/project/" + file,
          operation: "create" as const,
          status: "failed" as const,
          reason: "kept_only_copy",
        })),
      ]);
    }, names);
    const toast = page.locator("[data-sonner-toast]");
    await expect(toast).toHaveCount(1);
    await expect(toast.getByText("Restore details")).toBeVisible();
    await expect(
      toast.getByText(
        count === 1 ? "1 file left unchanged." : "6 files left unchanged.",
      ),
    ).toBeVisible();
    await expect(
      toast.getByText(
        count === 1
          ? "It may be the only good copy left."
          : "Each may be the only good copy left.",
      ),
    ).toBeVisible();
    await expect(toast.getByRole("listitem")).toHaveText(names);
    await page.clock.fastForward(LONGER_THAN_A_MESSAGE_STAYS_MS);
    await expect(toast).toBeVisible();
  });
}
