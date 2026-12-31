import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// Browser regression: pictures, comments and quotes attached to a message take
// a small, steady amount of room, in the message box and in the sent message.
// How tall a row is and whether it fits a phone are decided by layout.

const PHONE = { width: 390, height: 740 };

async function openBox(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("message-attachments")}?where=box&${query}`);
  await expect(page.locator("[data-composer-editor]")).toBeVisible();
}

async function openSent(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("message-attachments")}?where=sent&${query}`);
  await expect(page.locator("[data-user-message-display]")).toBeVisible();
}

function group(page: Page) {
  return page.getByTestId("comment-group-card");
}

async function expectNoSidewaysOverflow(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test("twelve comments take no more height than two, in the box and once sent", async ({
  page,
}) => {
  await openBox(page, "comments=2&pages=1");
  const two = await boxOf(page.locator("[data-composer-editor-frame]"));
  await openBox(page, "comments=12&pages=1");
  await expect(group(page)).toHaveCount(1);
  const twelve = await boxOf(page.locator("[data-composer-editor-frame]"));
  expect(twelve.height).toBeCloseTo(two.height, 0);

  await openSent(page, "comments=2&pages=1");
  const sentTwo = await boxOf(page.locator("[data-user-message-display]"));
  await openSent(page, "comments=12&pages=1");
  const sentTwelve = await boxOf(page.locator("[data-user-message-display]"));
  expect(sentTwelve.height).toBeCloseTo(sentTwo.height, 0);
});

test("a comment card stands as tall as the pictures beside it, above the words", async ({
  page,
}) => {
  await openSent(page, "images=2&comments=3&pages=1");
  const card = await boxOf(group(page));
  const picture = await boxOf(
    // The button lies inside its tile's border.
    page.locator("div:has(> [data-attachment-image-tile])").first(),
  );
  const words = await boxOf(page.getByText("Fix these, please"));

  expect(card.height).toBeCloseTo(picture.height, 0);
  expect(card.y + card.height).toBeLessThanOrEqual(words.y);
});

for (const where of ["box", "sent"] as const) {
  test(`nine pictures share one row: ${where}`, async ({ page }) => {
    const open = where === "box" ? openBox : openSent;
    await open(page, "images=9");
    const tiles = page.locator("[data-attachment-image-tile]");
    await expect(tiles).toHaveCount(9);

    expect((await boxOf(tiles.last())).y).toBeCloseTo(
      (await boxOf(tiles.first())).y,
      0,
    );
  });

  test(`one comment stands beside the picture: ${where}`, async ({ page }) => {
    const open = where === "box" ? openBox : openSent;
    await open(page, "images=1&comments=1&pages=1");
    const card = await boxOf(page.getByTestId("browser-annotation-card"));
    const picture = await boxOf(page.locator("[data-attachment-image-tile]"));

    expect(card.x).toBeGreaterThan(picture.x + picture.width);
    expect(card.y).toBeLessThan(picture.y + picture.height);
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true });

  for (const where of ["box", "sent"] as const) {
    test(`every picture is reachable: ${where}`, async ({ page }) => {
      const open = where === "box" ? openBox : openSent;
      await open(page, "images=30");
      await expect(page.locator("[data-attachment-image-tile]")).toHaveCount(
        30,
      );

      await expectNoSidewaysOverflow(page);
      const last = page.locator("[data-attachment-image-tile]").last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      if (where === "box") {
        const shelf = page.locator("[data-composer-attachment-strip]");
        expect((await boxOf(shelf)).height).toBeLessThanOrEqual(
          PHONE.height * 0.4 + 1,
        );
      }
    });

    test(`many attachments fit the width: ${where}`, async ({ page }) => {
      const open = where === "box" ? openBox : openSent;
      await open(page, "images=9&comments=12&pages=3&quotes=prs,terminal");

      await expectNoSidewaysOverflow(page);
      const card = await boxOf(group(page).first());
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(PHONE.width);
    });
  }
});

test("one comment is removed from the open list and brought back", async ({
  page,
}) => {
  await openBox(page, "images=2&comments=3&pages=1");
  await group(page).click();
  const list = page.getByRole("group", { name: "Attachments" });
  const rows = list.getByTestId("browser-annotation-card");
  await expect(rows).toHaveCount(3);

  await rows.first().getByRole("button", { name: "Remove annotation" }).click();
  await expect(rows).toHaveCount(2);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(3);
});

test("a sent group opens every comment beside its picture", async ({
  page,
}) => {
  await openSent(page, "comments=3&pages=1");
  await group(page).click();

  const reader = page.getByRole("dialog");
  const picture = reader.locator("img").first();
  await expect(picture).toBeVisible();
  const entries = reader.getByLabel("Attachments").getByRole("button");
  await expect(entries).toHaveCount(3);
  for (const [index, words] of [
    "The petals should fade out softly at the edge, not stop dead",
    "Too much space above this heading",
    "Use the same green as the button",
  ].entries()) {
    const entry = entries.nth(index);
    await entry.click();
    await expect(entry).toHaveAttribute("aria-current", "true");
    await expect(entry).toContainText(words);
    await expect(picture).toHaveAttribute(
      "src",
      (await entry.locator("img").getAttribute("src")) ?? "",
    );
  }
});
