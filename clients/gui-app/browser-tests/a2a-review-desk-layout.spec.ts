import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The review desk's actions stay REACHABLE at compact heights: the reader's
// top bar, the receipt and the decision bar (comment, Reject, Approve) are not
// clipped by the dialog, the message scroller takes the rest of the reader and
// scrolls, and the decision bar is pinned outside it, at most about 60% of the
// reader. jsdom cannot measure any of this.
//
// The page is the real queue dialog over a stubbed host
// (`src/__tests__/browser/a2a-review-desk-layout.tsx`); its sign-in is faked
// because the claim is about layout. The measured state is the busiest one:
// a long message, a long screening note, the receipt of an earlier decision,
// the note that the reviewer's message was replaced by the list, a comment
// over the limit and its error line.

const BODY_END = "END-OF-THE-LONG-MESSAGE";
const SLACK_PX = 1;
/** The decision bar's share of the reader: 45% at compact heights (640 px or less), else 60%. */
function barShareFor(viewportHeight: number): number {
  return viewportHeight <= 640 ? 0.45 : 0.6;
}
/** The comment's tallest box: 4 rem at compact heights, else 8 rem, plus its border. */
function commentCapFor(viewportHeight: number): number {
  return (viewportHeight <= 640 ? 64 : 128) + 2;
}

const VIEWPORTS = [
  { name: "a landscape phone", width: 844, height: 390 },
  { name: "the narrow layout", width: 390, height: 640 },
  { name: "a short desktop", width: 1280, height: 520 },
  { name: "a tall desktop", width: 1280, height: 900 },
] as const;

/** Example screenshots of the real dialog, for the people comparing it with the proposal. */
const SHOTS_DIRECTORY = path.join(
  homedir(),
  ".traycer/epics/e3372b79-387c-4d16-8de3-abc731a609ca/scratch/review-desk-shots",
);

async function shoot(dialog: Locator, name: string): Promise<void> {
  await mkdir(SHOTS_DIRECTORY, { recursive: true });
  await dialog.screenshot({ path: path.join(SHOTS_DIRECTORY, name) });
}

const OVER_LIMIT_COMMENT = "A long comment about this message. ".repeat(160);

/** Loads the page and waits for the queue's list; the narrow layout starts on it. */
async function loadQueue(page: Page, data: "stress" | "normal"): Promise<void> {
  await page.goto(`${fixture("a2a-review-desk-layout")}?data=${data}`);
  await expect(page.getByTestId("a2a-review-queue-dialog")).toBeVisible();
  await expect(page.getByTestId("a2a-review-queue-row").first()).toBeVisible();
}

/** Reads `reviewId`: from the list, returning to it first when a narrow window shows the reader. */
async function openMessage(page: Page, reviewId: string): Promise<void> {
  const open = page.locator(
    `[data-review-id="${reviewId}"] [data-a2a-review-row-open]`,
  );
  if (!(await open.isVisible())) {
    await page.getByTestId("a2a-review-queue-back").click();
  }
  await open.click();
  await expect(page.getByTestId("a2a-review-queue-reader")).toHaveAttribute(
    "data-review-id",
    reviewId,
  );
  await expect(page.getByText(BODY_END)).toBeAttached();
  await nextFrames(page, 3);
}

async function openFirstMessage(page: Page): Promise<void> {
  await loadQueue(page, "stress");
  await openMessage(page, "r-001");
}

/**
 * The busiest state, all at once: the receipt of a decision, the hold note
 * (the list replaced the message being read), and a comment over the limit
 * with its error line. A comment typed after the replacement would re-arm the
 * controls and clear the note, so the long comment is written for r-003 first;
 * the reviewer then decides r-001 (the desk advances to r-002), and r-002
 * leaves the queue, so the list puts r-003 in front of them.
 */
async function reachBusiestState(page: Page): Promise<void> {
  await loadQueue(page, "stress");
  await openMessage(page, "r-003");
  await page.getByTestId("a2a-review-queue-comment").fill(OVER_LIMIT_COMMENT);
  await expect(page.getByText("This comment is too long.")).toBeVisible();
  await openMessage(page, "r-001");
  await page.getByTestId("a2a-review-queue-comment").fill("Looks fine.");
  await page.getByTestId("a2a-review-queue-approve").click();
  await expect(page.getByTestId("a2a-review-queue-receipt")).toContainText(
    "Approved",
  );
  await expect(page.getByTestId("a2a-review-queue-reader")).toHaveAttribute(
    "data-review-id",
    "r-002",
  );
  await page.evaluate("window.__a2aReviewDeskLayout.dropRow('r-002')");
  await expect(page.getByTestId("a2a-review-queue-retargeted")).toBeVisible();
  await expect(page.getByTestId("a2a-review-queue-reader")).toHaveAttribute(
    "data-review-id",
    "r-003",
  );
  await expect(page.getByText("This comment is too long.")).toBeVisible();
  await nextFrames(page, 3);
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

/**
 * Whether nothing clips or covers the element: its box lies inside the box of
 * every scrolling ancestor, and, unless it takes no pointer input (a disabled
 * button), it is the hit target at its own centre.
 */
function isUnclipped(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    for (
      let ancestor = element.parentElement;
      ancestor !== null;
      ancestor = ancestor.parentElement
    ) {
      const style = getComputedStyle(ancestor);
      if (style.overflowY === "visible" && style.overflowX === "visible") {
        continue;
      }
      const clip = ancestor.getBoundingClientRect();
      if (
        rect.top < clip.top - 1 ||
        rect.bottom > clip.bottom + 1 ||
        rect.left < clip.left - 1 ||
        rect.right > clip.right + 1
      ) {
        return false;
      }
    }
    if (getComputedStyle(element).pointerEvents === "none") return true;
    const hit = document.elementFromPoint(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
    );
    return hit !== null && element.contains(hit);
  });
}

/**
 * Reachable: after scrolling it into view in ITS OWN scroller, the element's
 * box lies within the dialog's visible box and nothing clips or covers it
 * (`isUnclipped`).
 */
async function expectReachable(
  dialog: Locator,
  target: Locator,
  name: string,
): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await boxOf(target);
  const frame = await boxOf(dialog);
  expect(box.width, `${name} has a width`).toBeGreaterThan(0);
  expect(box.height, `${name} has a height`).toBeGreaterThan(0);
  expect(box.y, `${name} top is inside the dialog`).toBeGreaterThanOrEqual(
    frame.y - SLACK_PX,
  );
  expect(
    box.y + box.height,
    `${name} bottom is inside the dialog`,
  ).toBeLessThanOrEqual(frame.y + frame.height + SLACK_PX);
  expect(box.x, `${name} left is inside the dialog`).toBeGreaterThanOrEqual(
    frame.x - SLACK_PX,
  );
  expect(
    box.x + box.width,
    `${name} right is inside the dialog`,
  ).toBeLessThanOrEqual(frame.x + frame.width + SLACK_PX);
  expect(await isUnclipped(target), `${name} is not clipped or covered`).toBe(
    true,
  );
}

const PLAIN_SHOTS: Readonly<Partial<Record<string, string>>> = {
  "a short desktop": "stress-desktop.png",
  "the narrow layout": "stress-mobile.png",
};

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.name} at ${String(viewport.width)}x${String(viewport.height)}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("the reader's top bar, the receipt and the decision bar are reachable", async ({
      page,
    }, testInfo) => {
      test.setTimeout(45_000);
      await reachBusiestState(page);
      const dialog = page.getByTestId("a2a-review-queue-dialog");
      const reader = page.getByRole("region", { name: "Reader" });

      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-position"),
        "the reader's position",
      );
      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-receipt"),
        "the receipt",
      );
      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-comment"),
        "the comment",
      );
      await expectReachable(
        dialog,
        page.getByText("This comment is too long."),
        "the comment's error line",
      );
      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-retargeted"),
        "the hold note",
      );
      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-reject"),
        "Reject",
      );
      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-approve"),
        "Approve",
      );
      testInfo.annotations.push({
        type: "measured",
        description: JSON.stringify({
          viewport: viewport.name,
          dialog: await boxOf(dialog),
          reader: await boxOf(reader),
        }),
      });
    });

    test("the message scroller takes the rest of the reader and scrolls, and the decision bar is pinned outside it at no more than its share of the reader", async ({
      page,
    }, testInfo) => {
      test.setTimeout(45_000);
      await reachBusiestState(page);
      const reader = page.getByRole("region", { name: "Reader" });
      const scroller = page.getByTestId("a2a-review-queue-reader-scroll");
      const comment = page.getByTestId("a2a-review-queue-comment");
      const bar = reader.locator(":scope > div").last();

      await expect(bar).toContainText("Approve");
      expect(
        await scroller.getByTestId("a2a-review-queue-comment").count(),
        "the comment is not inside the message scroller",
      ).toBe(0);
      await expect(bar.getByTestId("a2a-review-queue-comment")).toBeAttached();
      await expect(comment).toBeVisible();

      const readerBox = await boxOf(reader);
      const scrollerBox = await boxOf(scroller);
      const barBox = await boxOf(bar);
      expect(
        barBox.height,
        "the decision bar's share of the reader",
      ).toBeLessThanOrEqual(
        readerBox.height * barShareFor(viewport.height) + SLACK_PX,
      );
      expect(
        Math.abs(scrollerBox.y + scrollerBox.height - barBox.y),
        "the message scroller ends where the decision bar begins",
      ).toBeLessThanOrEqual(SLACK_PX);
      expect(
        scrollerBox.height,
        "the message scroller keeps room to show something",
      ).toBeGreaterThan(0);

      // The long message scrolls inside its own scroller, and the bar stays.
      const range = await scroller.evaluate((element) => ({
        client: element.clientHeight,
        scroll: element.scrollHeight,
      }));
      expect(
        range.scroll,
        "the message overflows its scroller",
      ).toBeGreaterThan(range.client);
      await scroller.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await nextFrames(page, 2);
      expect(
        await scroller.evaluate((element) => element.scrollTop),
        "the message scroller scrolled",
      ).toBeGreaterThan(0);
      expect(
        await scroller.evaluate(
          (element) =>
            element.scrollTop + element.clientHeight >=
            element.scrollHeight - 1,
        ),
        "the message scrolled to its end",
      ).toBe(true);
      const pinned = await boxOf(bar);
      expect(pinned.y, "the bar did not move with the message").toBe(barBox.y);
      testInfo.annotations.push({
        type: "measured",
        description: JSON.stringify({
          viewport: viewport.name,
          reader: readerBox,
          scroller: scrollerBox,
          bar: barBox,
          barShare: barBox.height / readerBox.height,
          scrollerRange: range,
        }),
      });
    });

    test("the comment starts one line tall and grows to its cap, and the error and hold lines stay in the dialog", async ({
      page,
    }) => {
      await openFirstMessage(page);
      const dialog = page.getByTestId("a2a-review-queue-dialog");
      const comment = page.getByTestId("a2a-review-queue-comment");

      const before = await boxOf(comment);
      expect(
        before.height,
        "the comment starts about one line tall",
      ).toBeLessThanOrEqual(48);

      await comment.fill(OVER_LIMIT_COMMENT);
      await expect(page.getByText("This comment is too long.")).toBeVisible();
      const after = await boxOf(comment);
      // A bar held to its share of a short reader may leave the textarea no
      // room to grow: the text then scrolls inside it instead.
      expect(
        await comment.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
        "the long comment does not fit its box",
      ).toBe(true);
      expect(after.height, "the comment stops at its cap").toBeLessThanOrEqual(
        commentCapFor(viewport.height),
      );
      await expectReachable(
        dialog,
        page.getByText("This comment is too long."),
        "the comment's error line",
      );
      await expectReachable(
        dialog,
        page.getByTestId("a2a-review-queue-approve"),
        "Approve",
      );
    });

    test("a long screening note is clamped behind a Show more toggle that flips aria-expanded", async ({
      page,
    }) => {
      await openFirstMessage(page);
      const note = page.getByTestId("a2a-review-queue-note");
      const toggle = page.getByTestId("a2a-review-queue-note-toggle");
      const clamp = () =>
        note.evaluate((element) => getComputedStyle(element).webkitLineClamp);

      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(await clamp(), "the long note is clamped to three lines").toBe(
        "3",
      );
      const clamped = await boxOf(note);

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(await clamp(), "the opened note is not clamped").toBe("none");
      expect((await boxOf(note)).height).toBeGreaterThan(clamped.height);

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(await clamp()).toBe("3");
    });

    test("a decision is sent by a real click on Approve", async ({ page }) => {
      await openFirstMessage(page);
      const plainShot = PLAIN_SHOTS[viewport.name];
      if (plainShot !== undefined) {
        await shoot(page.getByTestId("a2a-review-queue-dialog"), plainShot);
      }
      await page.getByTestId("a2a-review-queue-approve").click();

      await expect
        .poll(() =>
          page.evaluate<number>("window.__a2aReviewDeskLayout.decideCalls()"),
        )
        .toBe(1);
    });

    if (viewport.name === "a short desktop") {
      test("the selection panel renders with three rows ticked and one item expanded", async ({
        page,
      }) => {
        await openFirstMessage(page);
        const rows = page.getByTestId("a2a-review-queue-row");
        for (const index of [0, 1, 2]) {
          await rows.nth(index).getByRole("checkbox").click();
        }
        const items = page.getByTestId("a2a-review-queue-selection-item");
        await expect(items).toHaveCount(3);
        await page
          .getByTestId("a2a-review-queue-selection-expand")
          .first()
          .click();
        await expect(page.getByText(BODY_END)).toBeAttached();
        await nextFrames(page, 3);
        await shoot(
          page.getByTestId("a2a-review-queue-dialog"),
          "stress-batch.png",
        );
      });
    }
  });
}

// Ordinary data, for the screenshots people compare with the proposal: current
// times, ids with distinct tails, a short note and message, and the team's
// name in the header.
async function openFirstOrdinaryMessage(page: Page): Promise<void> {
  await loadQueue(page, "normal");
  if ((await page.getByTestId("a2a-review-queue-reader").count()) === 0) {
    await page.locator("[data-a2a-review-row-open]").first().click();
  }
  await expect(page.getByTestId("a2a-review-queue-message")).toBeVisible();
  await nextFrames(page, 3);
}

test.describe("ordinary data on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the reader shows the team's name and a short note without a toggle", async ({
    page,
  }) => {
    await openFirstOrdinaryMessage(page);
    const dialog = page.getByTestId("a2a-review-queue-dialog");
    await shoot(dialog, "normal-desktop.png");

    await expect(dialog.getByText("Platform team")).toBeVisible();
    await expect(page.getByTestId("a2a-review-queue-note")).toBeVisible();
    await expect(page.getByTestId("a2a-review-queue-note-toggle")).toHaveCount(
      0,
    );
  });

  test("the selection panel renders with three rows ticked and one item expanded", async ({
    page,
  }) => {
    await openFirstOrdinaryMessage(page);
    const rows = page.getByTestId("a2a-review-queue-row");
    for (const index of [0, 1, 2]) {
      await rows.nth(index).getByRole("checkbox").click();
    }
    await expect(
      page.getByTestId("a2a-review-queue-selection-item"),
    ).toHaveCount(3);
    await page.getByTestId("a2a-review-queue-selection-expand").first().click();
    await nextFrames(page, 3);
    await shoot(
      page.getByTestId("a2a-review-queue-dialog"),
      "normal-batch.png",
    );
  });
});

test.describe("ordinary data on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the reader renders in the narrow layout", async ({ page }) => {
    await openFirstOrdinaryMessage(page);
    await shoot(
      page.getByTestId("a2a-review-queue-dialog"),
      "normal-mobile.png",
    );
  });
});

test("inline review follows the settings pane width even on a wide desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("a2a-review-desk-layout")}?data=normal&inline`);
  const pane = page.getByTestId("inline-review-queue");
  const first = pane.locator("[data-a2a-review-row-open]").first();
  await expect(first).toBeVisible();
  await expect(pane.getByTestId("a2a-review-queue-message")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await first.click();
  await pane.evaluate((node) => {
    node.style.width = "390px";
  });
  await pane.getByTestId("a2a-review-queue-back").click();
  await first.click();
  await expect(first).toBeHidden();
  await pane.getByTestId("a2a-review-queue-approve").click();
  await expect(pane.getByTestId("a2a-review-queue-receipt")).toContainText(
    "Approved",
  );
});
