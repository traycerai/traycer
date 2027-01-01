import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";

// A comment's notification is titled with its artifact, whose name is read
// after the row or the toast is drawn. What is on screen must not move when it
// arrives, however long it is.
//
// Drives `src/__tests__/browser/comment-notification-titles.html`.

declare global {
  interface Window {
    __commentTitles?: {
      readonly answer: () => void;
      readonly showToast: (id: string) => void;
    };
  }
}

const LONG_TITLE = /^Opening hours, staffing and deliveries/;

const SCREENS = [
  {
    name: "desktop",
    viewport: { width: 1280, height: 800 },
    bell: "notifications-bell",
  },
  {
    name: "phone",
    viewport: { width: 390, height: 844 },
    bell: "mobile-notifications-button",
  },
] as const;

async function load(page: Page): Promise<void> {
  await page.goto(fixture("comment-notification-titles"));
  await page.evaluate(() => document.fonts.ready);
}

async function answer(page: Page): Promise<void> {
  await page.evaluate(() => window.__commentTitles?.answer());
}

async function boxesOf(rows: Locator): Promise<Box[]> {
  return Promise.all((await rows.all()).map(boxOf));
}

for (const { name, viewport, bell } of SCREENS) {
  test.describe(`on a ${name}`, () => {
    test.use({ viewport });

    test("names each comment's artifact in the list and moves no row", async ({
      page,
    }) => {
      await load(page);
      await page.getByTestId(bell).click();
      const rows = page.getByTestId("notification-entry");
      const titles = page.getByTestId("notification-title");
      const bodies = page.getByTestId("notification-body");
      const sentences = [
        "dana replied to a comment",
        "dana mentioned you in a comment",
        "sam replied to a comment",
        "dana resolved a comment",
        "sam deleted a comment thread",
      ];
      await expect(titles).toHaveText(sentences.map(() => "Collaboration"));
      await expect(bodies).toHaveText(sentences);
      // The popover and the sheet slide in.
      await expect
        .poll(async () => {
          const before = await boxesOf(rows);
          await nextFrames(page, 3);
          return JSON.stringify(before) === JSON.stringify(await boxesOf(rows));
        })
        .toBe(true);
      const before = await boxesOf(rows);

      await answer(page);

      await expect(titles).toHaveText([
        "Winter menu",
        LONG_TITLE,
        "Collaboration",
        "Checkout flow",
        "Price list.pdf",
      ]);
      await expect(bodies).toHaveText(sentences);
      expect(await boxesOf(rows)).toEqual(before);
    });

    for (const { id, title } of [
      { id: "menu", title: "Winter menu" as const },
      { id: "plan", title: LONG_TITLE },
    ]) {
      test(`names the artifact in the toast about "${id}" and keeps its size`, async ({
        page,
      }) => {
        await load(page);
        await page.evaluate((shown) => {
          window.__commentTitles?.showToast(shown);
        }, id);
        const toast = page.locator("[data-sonner-toast]");
        const words = toast.locator("[data-notification-toast-action] > span");
        await expect(words.first()).toHaveText("Collaboration");
        await expect
          .poll(async () => {
            const before = await boxOf(toast);
            await nextFrames(page, 3);
            return (await boxOf(toast)).y === before.y;
          })
          .toBe(true);
        const before = await boxOf(toast);

        await answer(page);

        await expect(words.first()).toHaveText(title);
        expect(await boxOf(toast)).toEqual(before);
        const line = await boxOf(words.first());
        expect(line.x + line.width).toBeLessThanOrEqual(
          before.x + before.width,
        );
      });
    }
  });
}
