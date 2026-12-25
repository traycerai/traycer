import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

/**
 * The Updates tab's "Update automatically" row never squeezes its explanation to
 * make room for the version badge: where the two do not fit side by side, the
 * badge goes under the text, whole and inside the card.
 */

const SWITCH = "host-auto-update-fixture-host";
const BADGE = "host-version-pill-fixture-host";
const VERSION = "Traycer 2.0.0-staging.565.g6cc2fb0";

function explanation(page: Page) {
  return page.getByText(/^Applied on this host/);
}

async function openRow(page: Page, width: number, query: string) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture("host-auto-update-row")}?${query}`);
  await expect(page.getByTestId(SWITCH)).toBeVisible();
  await nextFrames(page, 2);
}

// 1280 is a desktop window whose Hosts list leaves the card a phone's width.
for (const width of [390, 430, 573, 1280]) {
  for (const state of ["current", "pending"]) {
    test(`the badge goes under readable text at ${String(width)}, ${state}`, async ({
      page,
    }) => {
      await openRow(page, width, `state=${state}`);
      const badge = page.getByTestId(BADGE);
      await expect(badge).toContainText(VERSION);
      if (state === "pending") {
        await expect(badge).toContainText("Update pending");
      }

      const lines = await explanation(page).evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const tops = [...range.getClientRects()].map((rect) => rect.top);
        return new Set(tops.map(Math.round)).size;
      });
      expect(lines).toBeLessThanOrEqual(3);

      const text = await boxOf(explanation(page));
      const pill = await boxOf(badge);
      const toggle = await boxOf(page.getByTestId(SWITCH));
      const card = await boxOf(page.getByTestId(SWITCH).locator("xpath=../.."));
      expect(text.x).toBeGreaterThan(toggle.x + toggle.width);
      expect(pill.y).toBeGreaterThanOrEqual(text.y + text.height);
      expect(pill.x).toBeGreaterThanOrEqual(card.x);
      expect(pill.x + pill.width).toBeLessThanOrEqual(card.x + card.width);
      expect(pill.y + pill.height).toBeLessThanOrEqual(card.y + card.height);
    });
  }
}

test("the badge stays beside the text where the card has the room", async ({
  page,
}) => {
  await openRow(page, 1280, "state=pending&list=none");
  const title = await boxOf(page.getByText("Update automatically"));
  const text = await boxOf(explanation(page));
  const pill = await boxOf(page.getByTestId(BADGE));
  const middle = pill.y + pill.height / 2;
  expect(pill.x).toBeGreaterThanOrEqual(title.x + title.width);
  expect(middle).toBeGreaterThan(title.y);
  expect(middle).toBeLessThan(text.y + text.height);
});

test("the text stays beside the switch in the narrowest card", async ({
  page,
}) => {
  await openRow(page, 960, "state=registry");
  const toggle = await boxOf(page.getByTestId(SWITCH));
  const title = await boxOf(page.getByText("Auto-update", { exact: true }));
  const text = await boxOf(explanation(page));
  // The switch is centred against the title and its explanation together.
  expect(title.x).toBeGreaterThanOrEqual(toggle.x + toggle.width);
  expect(toggle.y).toBeGreaterThanOrEqual(title.y);
  expect(toggle.y + toggle.height).toBeLessThanOrEqual(text.y + text.height);
});
