import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// A new thread's draft shows the message it was started from over its box, and
// a part of it selected with the mouse is quoted into the box.

test.use({ viewport: { width: 620, height: 800 } });

const messageOf = (page: Page) =>
  page.getByRole("region", { name: "Message this thread starts from" });
const boxEditor = (page: Page) => page.locator('[contenteditable="true"]');

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("thread-draft-message")}${query}`);
  await expect(messageOf(page)).toBeVisible();
  await expect(boxEditor(page)).toBeVisible();
  await nextFrames(page, 2);
}

test("a part of the message selected with the mouse is quoted into the box", async ({
  page,
}, testInfo) => {
  await open(page, "");
  await boxEditor(page).click();
  await page.keyboard.type("Look at this:");
  const line = messageOf(page).getByText("I'm running the tests on it now.");
  const box = await boxOf(line);
  await testInfo.attach("draft", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  await page.mouse.click(box.x + 40, box.y + box.height / 2, { clickCount: 3 });
  await page.getByRole("button", { name: "Quote" }).click();

  await expect(boxEditor(page).locator("blockquote")).toHaveText(
    "I'm running the tests on it now.",
  );
  await expect(boxEditor(page)).toContainText("Look at this:");
  await expect(boxEditor(page)).toBeFocused();
  await testInfo.attach("quoted", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("a message longer than the pane scrolls over a box that stays in view", async ({
  page,
}, testInfo) => {
  await open(page, "?message=long");
  const region = await boxOf(messageOf(page));
  const editor = await boxOf(boxEditor(page));
  const pane = await boxOf(page.getByTestId("pane"));

  expect(region.y).toBeGreaterThanOrEqual(pane.y);
  expect(region.y + region.height).toBeLessThanOrEqual(editor.y);
  expect(editor.y + editor.height).toBeLessThan(pane.y + pane.height);
  await testInfo.attach("long", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  const last = messageOf(page).getByText("Paragraph 60 of the message.");
  await expect(last).not.toBeInViewport();
  await page.mouse.move(region.x + 60, region.y + region.height / 2);
  await page.mouse.wheel(0, 10_000);
  await expect(last).toBeInViewport();
});

test("a person's message stands on the right, with its own line breaks", async ({
  page,
}, testInfo) => {
  await open(page, "?message=person");
  const region = await boxOf(messageOf(page));
  const bubble = messageOf(page).getByText("Fix the bell.");
  const box = await boxOf(bubble);

  expect(box.x + box.width).toBeCloseTo(region.x + region.width, 0);
  expect(box.x).toBeGreaterThan(region.x + region.width / 2);
  expect(await bubble.innerText()).toBe("Fix the bell.\nOn mobile too.");
  await testInfo.attach("person", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
